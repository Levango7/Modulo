//! ai/history.rs —— 对话历史落盘（D-02 拆分；Spec §6：`ai/history.json` 原子写）。
//!
//! **谁写**：`ai_chat` 每轮成功结束后 upsert（空 assistant 也落 user）。
//! ai_chat 入参是**请求窗口**（可能已被前端压缩），流式期间后端另行累积 assistant
//! 增量；`upsert_conversation` 按「最后一个 user 起的尾部」增量合并，保留更早原文。
//! **title**：取首条 user 消息前 24 字（确定性生成，不花一次 AI 调用，不假装智能）。
//! **不进备份、不进同步**（2026-10-30 定，与四决策第④条一致）：`backup.ts` 的包只带
//! 版面 / 方案册 / 卡片内容与非敏感设置；历史含对话原文，体积与隐私都不该顺手带走。
//! 一键清除已落地为 `ai_history_clear`（D-11，Spec §6），幂等，与 delete 共用 HISTORY_LOCK。

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::events::Usage;

/// title 截断长度（字）。超了截断加省略号，不花 AI
const TITLE_MAX_CHARS: usize = 24;
/// 历史账本上限（P2-2，2026-12-21）：最多留多少条对话 / 每条对话留多少条消息。
const MAX_CONVERSATIONS: usize = 200;
const MAX_MESSAGES_PER_CONV: usize = 500;
/// 历史文件大小上限：超过就按坏档处理（改名留档 + 空历史继续），不把整份读进内存。
const MAX_HISTORY_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// 一条消息（落盘形态；ts 为 Unix 秒）
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMsg {
    pub role: String,
    pub content: String,
    pub ts: u64,
    /// F-33：该轮 assistant 回复的 token 用量（可选；旧档缺省不写键；只挂在 assistant 上）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub updated_at: u64,
    #[serde(default)]
    pub messages: Vec<HistoryMsg>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
struct HistoryDoc {
    #[serde(default)]
    conversations: Vec<Conversation>,
}

/// ai_history_list 条目（不带消息体，列表页只吃摘要）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub id: String,
    pub title: String,
    pub updated_at: u64,
    pub message_count: usize,
}

/// ai_history_get 返回（契约形态）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDetail {
    pub id: String,
    pub messages: Vec<HistoryMsg>,
}

/// F-34：全局 / 月度 token 用量统计（来自历史里已落盘的 assistant usage）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub total_tokens: u64,
    /// ts >= since（本月起点）的已确认 token 之和
    pub since_tokens: u64,
    pub known_messages: usize,
    /// 没有可用 usage 的 assistant 消息数（旧档 / 关掉统计 / 空回复）
    pub unknown_messages: usize,
}

fn usage_total_tokens(u: &Usage) -> Option<u64> {
    u.total_tokens.or_else(|| {
        u.prompt_tokens
            .zip(u.completion_tokens)
            .map(|(p, c)| p.saturating_add(c))
    })
}

fn usage_stats_of(messages: &[HistoryMsg], since: u64) -> UsageStats {
    let mut out = UsageStats {
        total_tokens: 0,
        since_tokens: 0,
        known_messages: 0,
        unknown_messages: 0,
    };
    for m in messages {
        if m.role != "assistant" {
            continue;
        }
        match m.usage.as_ref().and_then(usage_total_tokens) {
            Some(n) => {
                out.total_tokens = out.total_tokens.saturating_add(n);
                out.known_messages += 1;
                if m.ts >= since {
                    out.since_tokens = out.since_tokens.saturating_add(n);
                }
            }
            None => out.unknown_messages += 1,
        }
    }
    out
}

/// 读改写全局锁：并发两个会话收尾不能互相覆盖
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

fn history_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到数据目录: {e}"))?
        .join("ai");
    fs::create_dir_all(&dir).map_err(|e| format!("建 ai 目录失败: {e}"))?;
    Ok(dir.join("history.json"))
}

fn read_history(app: &AppHandle) -> Result<HistoryDoc, String> {
    let path = history_path(app)?;
    let meta = match fs::metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HistoryDoc::default()),
        Err(e) => return Err(format!("读对话历史失败: {e}")),
    };
    if meta.len() > MAX_HISTORY_FILE_BYTES {
        quarantine_history(&path)?;
        return Ok(HistoryDoc::default());
    }
    match fs::read_to_string(&path) {
        Ok(text) => match parse_history(&text) {
            Some(doc) => Ok(doc),
            None => {
                quarantine_history(&path)?;
                Ok(HistoryDoc::default())
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HistoryDoc::default()),
        Err(e) => Err(format!("读对话历史失败: {e}")),
    }
}

/// 坏档不再让所有历史命令一起失败（P2-2）：改名留档（`history.corrupt-<ts>.json`）后按空历史继续。
fn quarantine_history(path: &std::path::Path) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let target = path.with_file_name(format!("history.corrupt-{now}.json"));
    fs::rename(path, &target).map_err(|e| format!("坏掉的历史文件移走失败: {e}"))
}

/// 读档（P2-2）：严格解析优先；失败时逐条抢救能解析的 `Conversation`；彻底不是带
/// `conversations` 数组的 JSON → `None`（调用方改名留档 + 空历史继续）。
fn parse_history(text: &str) -> Option<HistoryDoc> {
    // 先确认是「有 conversations 数组的 JSON 对象」—— 否则 `{"x":1}` 这种
    // 会被结构体默认值吞成空历史（看似成功，实际不是历史文件，应当留档）。
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let arr = value.get("conversations")?.as_array()?;
    if let Ok(mut doc) = serde_json::from_value::<HistoryDoc>(value.clone()) {
        trim_doc(&mut doc);
        return Some(doc);
    }
    // 严格解析失败（某条对话坏了）时逐条抢救：坏的那条丢掉，其余继续
    let mut doc = HistoryDoc::default();
    for one in arr {
        if let Ok(c) = serde_json::from_value::<Conversation>(one.clone()) {
            doc.conversations.push(c);
        }
    }
    trim_doc(&mut doc);
    Some(doc)
}

/// 历史上限（P2-2）：每条对话只留最近 `MAX_MESSAGES_PER_CONV` 条；对话只留
/// `updated_at` 最大的 `MAX_CONVERSATIONS` 条（最旧的丢）。
fn trim_doc(doc: &mut HistoryDoc) {
    for c in &mut doc.conversations {
        if c.messages.len() > MAX_MESSAGES_PER_CONV {
            let drop = c.messages.len() - MAX_MESSAGES_PER_CONV;
            c.messages.drain(0..drop);
        }
    }
    if doc.conversations.len() > MAX_CONVERSATIONS {
        doc.conversations
            .sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        doc.conversations.truncate(MAX_CONVERSATIONS);
    }
}

/// 原子写（tmp + rename，同 storage.rs 纪律）。调用方必须已持 HISTORY_LOCK
fn write_history(app: &AppHandle, doc: &HistoryDoc) -> Result<(), String> {
    // P2-2：写前再夹一次上限（读档已 trim 过；upsert 刚合并完的那一条也可能超）。
    let mut bounded = doc.clone();
    trim_doc(&mut bounded);
    let bytes = serde_json::to_vec(&bounded).map_err(|e| format!("序列化对话历史失败: {e}"))?;
    let path = history_path(app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("写历史临时文件失败: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("替换历史文件失败: {e}"))?;
    Ok(())
}

/// title 从消息列表派生：首条 user 消息前 24 字；没有 user 消息（异常输入）给中性兜底
fn title_from(messages: &[(String, String)]) -> String {
    let first_user = messages
        .iter()
        .find(|(role, _)| role == "user")
        .map(|(_, content)| content.trim())
        .filter(|c| !c.is_empty());
    match first_user {
        Some(text) => {
            let mut out: String = text.chars().take(TITLE_MAX_CHARS).collect();
            if text.chars().count() > TITLE_MAX_CHARS {
                out.push('…');
            }
            out
        }
        None => "新对话".to_string(),
    }
}

/// 把本次请求的消息并入已有 transcript：**只追加本次请求最后一个 user 起的尾部**。
///
/// C12 前这里直接 `existing.messages = msgs`；而 `ai_chat` 收到的是前端压缩后的窗口
/// （system 摘要 + 最近若干轮 + 本轮 user）——于是每压缩一次，磁盘上的更早原文就被
/// 静默覆盖。现在改为：
/// 1. 新会话原样落盘本次请求（含首条 system）；
/// 2. 已有历史只追加 `incoming` 从**最后一个 user** 起的内容（本轮 user / tool 结果 +
///    assistant 回复），system 摘要和更早窗口一律忽略；
/// 3. **不做内容幂等**：同一句话 + 同一个回复可能是用户合法的重复轮；宁可极端重放时
///    多一条，也不静默吞掉新交换。幂等要等显式 requestId，不靠字符串相等。
///
/// 为什么用最后一个 user 作边界：`ai_chat` 每轮成功都会 upsert（空 assistant 也落
/// user），所以“上一轮已经落过”的最后一条一定在 existing 里；下一轮从本轮新 user
/// 开始追加即可。不按 assistant 内容匹配：Rust 存模型原文，前端下一次请求带的是
/// 剥掉 `@@act` 动作行后的正文，两者本来就可能不同。
fn merge_messages(existing: &[HistoryMsg], incoming: &[HistoryMsg]) -> Vec<HistoryMsg> {
    if existing.is_empty() {
        return incoming.to_vec();
    }
    let Some(start) = incoming.iter().rposition(|m| m.role == "user") else {
        // 没有 user 的请求没有可追加的对话内容；保持已有历史不变
        return existing.to_vec();
    };
    let mut out = existing.to_vec();
    out.extend(incoming[start..].iter().cloned());
    out
}

/// F-33：把本轮 usage 挂到**本次追加的最后一条 assistant 消息**上；last 不是 assistant
/// （例如空回复只追加了 user）就不挂 —— 绝不把本轮用量错挂到窗口里更早的助手消息。
fn attach_usage(messages: &mut [HistoryMsg], usage: Option<&Usage>) {
    if let (Some(u), Some(last)) = (usage, messages.last_mut()) {
        if last.role == "assistant" {
            last.usage = Some(u.clone());
        }
    }
}

/// upsert 一轮对话（ai_chat 每轮成功后调用一次；空 assistant 也落 user）。
/// messages 为**本次请求的窗口**；已有历史按 `merge_messages` 增量合并。不做内容幂等：
/// 重复内容可能是合法的新一轮，宁可极端重放时多一条，也不静默吞掉新交换。
/// ts 统一用当前时刻（消息级精确时间戳需要 ai_chat 逐条带出，MVP 不做——updatedAt 已足够列表排序）
/// F-33：`usage` 只挂到本次追加的 assistant 回复上（见 `attach_usage`）。
pub(crate) fn upsert_conversation(
    app: &AppHandle,
    id: &str,
    messages: &[(String, String)],
    usage: Option<&Usage>,
) -> Result<(), String> {
    let _guard = HISTORY_LOCK.lock().unwrap();
    let mut doc = read_history(app)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut msgs: Vec<HistoryMsg> = messages
        .iter()
        .map(|(role, content)| HistoryMsg {
            role: role.clone(),
            content: content.clone(),
            ts: now,
            usage: None,
        })
        .collect();
    attach_usage(&mut msgs, usage);
    match doc.conversations.iter_mut().find(|c| c.id == id) {
        Some(existing) => {
            // 已有会话保留首轮标题：压缩窗口的第一个 user 可能不是原首条 user
            existing.updated_at = now;
            existing.messages = merge_messages(&existing.messages, &msgs);
        }
        None => doc.conversations.insert(
            0,
            Conversation {
                id: id.to_string(),
                title: title_from(messages),
                updated_at: now,
                messages: msgs,
            },
        ),
    }
    write_history(app, &doc)
}

#[tauri::command]
pub fn ai_history_list(app: AppHandle) -> Result<Vec<HistoryItem>, String> {
    let doc = read_history(&app)?;
    let mut items: Vec<HistoryItem> = doc
        .conversations
        .iter()
        .map(|c| HistoryItem {
            id: c.id.clone(),
            title: c.title.clone(),
            updated_at: c.updated_at,
            message_count: c.messages.len(),
        })
        .collect();
    // 最近更新的在前（upsert 不换位，这里排序保证）
    items.sort_by_key(|c| std::cmp::Reverse(c.updated_at));
    Ok(items)
}

#[tauri::command]
pub fn ai_history_get(app: AppHandle, id: &str) -> Result<HistoryDetail, String> {
    let doc = read_history(&app)?;
    doc.conversations
        .into_iter()
        .find(|c| c.id == id)
        .map(|c| HistoryDetail {
            id: c.id,
            messages: c.messages,
        })
        .ok_or_else(|| "找不到这条对话，可能已删除".to_string())
}

/// 删一条（幂等）。Spec §6 的"一键清除"是另一条命令 ai_history_clear（D-11）
#[tauri::command]
pub fn ai_history_delete(app: AppHandle, id: &str) -> Result<(), String> {
    let _guard = HISTORY_LOCK.lock().unwrap();
    let mut doc = read_history(&app)?;
    doc.conversations.retain(|c| c.id != id);
    write_history(&app, &doc)
}

/// F-34：读全部历史聚合 token 用量（`since` 由前端按本机时区本月起点传 Unix 秒）。
#[tauri::command]
pub fn ai_usage_stats(app: AppHandle, since: u64) -> Result<UsageStats, String> {
    let doc = read_history(&app)?;
    let mut out = UsageStats {
        total_tokens: 0,
        since_tokens: 0,
        known_messages: 0,
        unknown_messages: 0,
    };
    for c in &doc.conversations {
        let s = usage_stats_of(&c.messages, since);
        out.total_tokens = out.total_tokens.saturating_add(s.total_tokens);
        out.since_tokens = out.since_tokens.saturating_add(s.since_tokens);
        out.known_messages += s.known_messages;
        out.unknown_messages += s.unknown_messages;
    }
    Ok(out)
}

/// 一键清除全部对话（Spec §6，D-11 落地）。幂等：没有历史也是成功。
/// 与 delete 的区别是粒度——delete 按 id 删一条，clear 清空整个列表；
/// 清空后文件仍在（空 conversations 数组），备份/导出面不受影响。
#[tauri::command]
pub fn ai_history_clear(app: AppHandle) -> Result<(), String> {
    let _guard = HISTORY_LOCK.lock().unwrap();
    let mut doc = read_history(&app)?;
    doc.conversations.clear();
    write_history(&app, &doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: &str, content: &str) -> HistoryMsg {
        HistoryMsg {
            role: role.to_string(),
            content: content.to_string(),
            ts: 0,
            usage: None,
        }
    }

    #[test]
    fn merge_只追加未见过的尾部不重复旧消息() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1"),
        ];
        let incoming = vec![
            msg("system", "压缩摘要"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            msg("assistant", "a2"),
        ];
        let out = merge_messages(&existing, &incoming);
        let got: Vec<(&str, &str)> = out
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("system", "旧 system"),
                ("user", "u1"),
                ("assistant", "a1"),
                ("user", "u2"),
                ("assistant", "a2"),
            ]
        );
        // 内容完全相同的下一轮是合法新交换（不做内容幂等）：应再追加，不静默吞掉
        let again = merge_messages(&out, &incoming);
        assert_eq!(again.len(), out.len() + 2);
    }

    #[test]
    fn merge_压缩窗口只剩后半段时仍接上() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            msg("assistant", "a2"),
        ];
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u2"),
            msg("assistant", "a2"),
            msg("user", "u3"),
            msg("assistant", "a3"),
        ];
        let out = merge_messages(&existing, &incoming);
        let got: Vec<(&str, &str)> = out
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("system", "旧 system"),
                ("user", "u1"),
                ("assistant", "a1"),
                ("user", "u2"),
                ("assistant", "a2"),
                ("user", "u3"),
                ("assistant", "a3"),
            ]
        );
    }

    #[test]
    fn merge_新会话保留请求里的system() {
        let out = merge_messages(
            &[],
            &[
                msg("system", "首次 system"),
                msg("user", "u1"),
                msg("assistant", "a1"),
            ],
        );
        let got: Vec<(&str, &str)> = out
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("system", "首次 system"),
                ("user", "u1"),
                ("assistant", "a1")
            ]
        );
    }

    #[test]
    fn merge_工具首轮无assistant且已有历史时保留本轮user() {
        // 工具首轮 assistant 可能为空；ai_chat 每轮成功都 upsert，所以 existing 已有 u2；
        // 下一轮 incoming 的最后一个 user 是工具结果，只追加工具结果 + 最终 assistant。
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
        ];
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            msg("user", "u2-tool-result"),
            msg("assistant", "a2"),
        ];
        let out = merge_messages(&existing, &incoming);
        let got: Vec<(&str, &str)> = out
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("system", "旧 system"),
                ("user", "u1"),
                ("assistant", "a1"),
                ("user", "u2"),
                ("user", "u2-tool-result"),
                ("assistant", "a2"),
            ]
        );
    }

    #[test]
    fn merge_助手原文与前端剥行后的正文不同也不重复旧轮() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1\n@@act {\"type\":\"addCard\"}"),
        ];
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            msg("assistant", "a2"),
        ];
        let out = merge_messages(&existing, &incoming);
        let got: Vec<(&str, &str)> = out
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("system", "旧 system"),
                ("user", "u1"),
                ("assistant", "a1\n@@act {\"type\":\"addCard\"}"),
                ("user", "u2"),
                ("assistant", "a2"),
            ]
        );
    }

    #[test]
    fn title_取首条user消息并截断() {
        let msgs = vec![
            ("system".to_string(), "你是助手".to_string()),
            (
                "user".to_string(),
                "帮我把这份会议纪要整理成三条要点，控制在两百字以内".to_string(),
            ),
        ];
        let title = title_from(&msgs);
        assert_eq!(title.chars().count(), TITLE_MAX_CHARS + 1); // 24 字 + 省略号
        assert!(title.starts_with("帮我把这份会议纪要"));
        assert!(title.ends_with('…'));
    }

    #[test]
    fn title_短消息不截断() {
        let msgs = vec![("user".to_string(), "你好".to_string())];
        assert_eq!(title_from(&msgs), "你好");
    }

    #[test]
    fn title_没有user消息给中性兜底() {
        assert_eq!(title_from(&[]), "新对话");
        let only_system = vec![("system".to_string(), "x".to_string())];
        assert_eq!(title_from(&only_system), "新对话");
        // 空 user 内容也走兜底，不出空 title
        let empty_user = vec![("user".to_string(), "   ".to_string())];
        assert_eq!(title_from(&empty_user), "新对话");
    }

    /// F-33：usage 只挂到最后一条 assistant（本轮回复）上；末尾是 user / None 都不挂。
    #[test]
    fn usage_只挂到最后一条助手消息并往返保留() {
        let u = Usage {
            prompt_tokens: Some(12),
            completion_tokens: Some(5),
            total_tokens: Some(17),
        };
        let mut msgs = vec![
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            msg("assistant", "a2"),
        ];
        attach_usage(&mut msgs, Some(&u));
        assert!(
            msgs[1].usage.is_none(),
            "更早的 assistant 不许被挂上本轮 usage"
        );
        assert_eq!(msgs[3].usage.as_ref(), Some(&u));

        // 空回复只有 user 结尾：不挂（不会错挂到窗口里更早的 assistant）
        let mut only_user = vec![
            msg("user", "u1"),
            msg("assistant", "old"),
            msg("user", "u2"),
        ];
        attach_usage(&mut only_user, Some(&u));
        assert!(only_user[1].usage.is_none());
        assert!(only_user[2].usage.is_none());

        // 落盘形状：usage 用 camelCase；没有 usage 的旧消息不写这个键
        let json = serde_json::to_string(&msgs).expect("序列化历史消息");
        assert!(
            json.contains(r#""usage":{"promptTokens":12,"completionTokens":5,"totalTokens":17}"#)
        );
        let old = msg("user", "旧");
        assert!(!serde_json::to_string(&old).unwrap().contains("usage"));
        let back: Vec<HistoryMsg> = serde_json::from_str(&json).expect("反序列化");
        assert_eq!(back[3].usage, Some(u));
    }

    /// F-34：全局 / 月度统计按 since 分账；缺 usage 记 unknown；user / system 不计。
    #[test]
    fn usage_stats按since分账并统计unknown() {
        let mut a1 = msg("assistant", "a1");
        a1.ts = 100;
        a1.usage = Some(Usage {
            prompt_tokens: Some(12),
            completion_tokens: Some(5),
            total_tokens: Some(17),
        });
        let mut a2 = msg("assistant", "a2");
        a2.ts = 50;
        a2.usage = Some(Usage {
            prompt_tokens: Some(10),
            completion_tokens: Some(4),
            total_tokens: None,
        });
        let mut a3 = msg("assistant", "old");
        a3.ts = 60;
        let s = usage_stats_of(&[msg("user", "q"), a1, a2, a3], 80);
        assert_eq!(s.total_tokens, 31, "17 + (10+4) 精确相加");
        assert_eq!(s.since_tokens, 17, "只有 ts=100 落在本月");
        assert_eq!(s.known_messages, 2);
        assert_eq!(s.unknown_messages, 1);
    }

    #[test]
    fn trim_限制消息数与对话数_保留最近() {
        let mut doc = HistoryDoc::default();
        for i in 0..(MAX_CONVERSATIONS + 5) {
            let mut c = Conversation {
                id: format!("c{i}"),
                title: "t".into(),
                updated_at: i as u64,
                messages: vec![],
            };
            for j in 0..(MAX_MESSAGES_PER_CONV + 3) {
                c.messages.push(msg("user", &format!("m{j}")));
            }
            doc.conversations.push(c);
        }
        trim_doc(&mut doc);
        assert_eq!(doc.conversations.len(), MAX_CONVERSATIONS);
        assert_eq!(
            doc.conversations[0].updated_at,
            (MAX_CONVERSATIONS + 4) as u64
        );
        assert_eq!(doc.conversations[0].messages.len(), MAX_MESSAGES_PER_CONV);
        assert_eq!(doc.conversations[0].messages[0].content, "m3");
    }

    #[test]
    fn parse_坏一条不影响其余_坏档不整体失败() {
        let good = r#"{"id":"c1","title":"t","updatedAt":2,"messages":[{"role":"user","content":"hi","ts":1}]}"#;
        let bad = r#"{"id":"c2","title":"t","updatedAt":3,"messages":"nope"}"#;
        let text = format!("{{\"conversations\":[{good},{bad}]}}");
        let doc = parse_history(&text).expect("顶层是对象，能抢救好的");
        assert_eq!(doc.conversations.len(), 1);
        assert_eq!(doc.conversations[0].id, "c1");
        // 彻底不是 JSON → None
        assert!(parse_history("{oops").is_none());
        // 是 JSON 但没有 conversations 数组 → None
        assert!(parse_history("{\"x\":1}").is_none());
        // 有 conversations 但全是坏条目 → 空 doc（仍 Some，不整体失败）
        let empty = parse_history("{\"conversations\":[{\"id\":1}]}").expect("数组在就还能继续");
        assert!(empty.conversations.is_empty());
        // 旧档没有 messages 字段也能读（#[serde(default)]）
        let legacy =
            parse_history("{\"conversations\":[{\"id\":\"c9\",\"title\":\"旧\",\"updatedAt\":1}]}")
                .unwrap();
        assert_eq!(legacy.conversations.len(), 1);
        assert!(legacy.conversations[0].messages.is_empty());
    }
}
