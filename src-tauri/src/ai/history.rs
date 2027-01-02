//! ai/history.rs —— 对话历史落盘（D-02 拆分；Spec §6：`ai/history.json` 原子写）。
//!
//! **谁写**：`ai_chat` 每轮成功结束后 upsert（空 assistant 也落 user）。
//! ai_chat 入参是**请求窗口**（可能已被前端压缩），流式期间后端另行累积 assistant
//! 增量；`upsert_conversation` 按「最后一个 user 起的尾部」增量合并，保留更早原文。
//! **title**：取首条 user 消息前 24 字（确定性生成，不花一次 AI 调用，不假装智能）。
//! **不进备份、不进同步**（2026-10-30 定，与四决策第④条一致）：`backup.ts` 的包只带
//! 版面 / 方案册 / 卡片内容与非敏感设置；历史含对话原文，体积与隐私都不该顺手带走。
//! 一键清除已落地为 `ai_history_clear`（D-11，Spec §6），幂等，与 delete 共用 HISTORY_LOCK。

use std::collections::HashSet;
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
/// F-47：坏档留档命名（`quarantine_history` 写、坏档列表/读取/恢复只认这个形状）。
const CORRUPT_PREFIX: &str = "history.corrupt-";
const CORRUPT_SUFFIX: &str = ".json";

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
    /// F-58：assistant 发起工具调用时的 OpenAI 线形状（可选；旧档缺省不写键）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<serde_json::Value>,
    /// F-58：工具消息投影成 user 时保留的 call id（可选；旧档缺省不写键）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// F-58：assistant 这一轮的工具步骤快照（id/name/args/step/result/error/source 等；
    /// 前端 `applyNativeToolProtocol` 随请求带来、Rust 仅用于历史回放，不发给模型）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_steps: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub updated_at: u64,
    #[serde(default)]
    pub messages: Vec<HistoryMsg>,
    /// F-64：历史上限累计裁掉的旧消息条数（旧档缺省 0；0 不写键；只做透明提示，不生成摘要）
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub trimmed: usize,
}

fn is_zero_usize(n: &usize) -> bool {
    *n == 0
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
    /// F-64：该会话累计因 500 条上限被裁掉的旧消息条数（0 不写键）
    #[serde(skip_serializing_if = "is_zero_usize")]
    pub trimmed: usize,
}

/// F-47：坏档留档列表条目（`ai_history_corrupt_list`）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CorruptHistoryInfo {
    pub name: String,
    /// 从文件名 `history.corrupt-<ts>.json` 里取出的 Unix 秒
    pub at: u64,
    pub size: u64,
}

/// F-47：恢复留档的结果（`ai_history_corrupt_restore`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRestoreOut {
    /// 这次从留档真正并入且 trim 后仍留在历史里的对话条数
    pub restored: usize,
    /// 留档里与当前历史同 id 而跳过的条数（当前优先）
    pub existing: usize,
    /// 并入了但因 `MAX_CONVERSATIONS` 上限又被 trim 掉的条数（留档会保留）
    pub dropped: usize,
    /// 留档里存在但解析不出来的坏条目数（>0 时留档会保留）
    pub malformed: usize,
    /// 合并并 trim 后的历史总条数
    pub total: usize,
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

fn ai_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("拿不到数据目录: {e}"))?
        .join("ai");
    fs::create_dir_all(&dir).map_err(|e| format!("建 ai 目录失败: {e}"))?;
    Ok(dir)
}

fn history_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(ai_dir(app)?.join("history.json"))
}

/// F-47：坏档留档文件名只认 `history.corrupt-<数字>.json`（纯数字时间戳）。
/// 返回时间戳秒；任何路径分隔 / 多余字符 / 大写一律拒 —— 坏档名来自前端，必须当不可信输入。
fn parse_corrupt_at(name: &str) -> Option<u64> {
    let digits = name
        .strip_prefix(CORRUPT_PREFIX)?
        .strip_suffix(CORRUPT_SUFFIX)?;
    if digits.is_empty() || digits.len() > 20 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u64>().ok()
}

fn corrupt_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if parse_corrupt_at(name).is_none() {
        return Err("坏档留档文件名不合法".to_string());
    }
    Ok(ai_dir(app)?.join(name))
}

/// F-47：留档原文里 `conversations` 数组的原始条数（坏条目也算）—— 用来区分
/// 「数组里全是坏条目」与「数组本来就是空的」。
fn archive_raw_count(text: &str) -> Option<usize> {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| {
            v.get("conversations")
                .and_then(serde_json::Value::as_array)
                .map(|a| a.len())
        })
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
    let target = path.with_file_name(format!("{CORRUPT_PREFIX}{now}{CORRUPT_SUFFIX}"));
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
            c.trimmed = c.trimmed.saturating_add(drop);
        }
    }
    if doc.conversations.len() > MAX_CONVERSATIONS {
        doc.conversations
            .sort_by_key(|a| std::cmp::Reverse(a.updated_at));
        doc.conversations.truncate(MAX_CONVERSATIONS);
    }
}

#[derive(Debug, Clone, PartialEq)]
struct MergeStats {
    restored: usize,
    existing: usize,
    dropped: usize,
}

/// F-47：把留档里解析出的对话并入当前历史；同 id 以当前为准，缺的追加，最后再 trim。
/// 返回真实统计（`restored` 只算 trim 后仍在历史里的新增；被上限 trim 掉的记 `dropped`）。
fn merge_recovered(current: &mut HistoryDoc, recovered: HistoryDoc) -> MergeStats {
    let mut current_ids: HashSet<String> =
        current.conversations.iter().map(|c| c.id.clone()).collect();
    let mut added: Vec<String> = Vec::new();
    let mut existing = 0;
    for c in recovered.conversations {
        if !current_ids.insert(c.id.clone()) {
            existing += 1;
            continue;
        }
        added.push(c.id.clone());
        current.conversations.push(c);
    }
    trim_doc(current);
    let final_ids: HashSet<String> = current.conversations.iter().map(|c| c.id.clone()).collect();
    let restored = added.iter().filter(|id| final_ids.contains(*id)).count();
    let dropped = added.len() - restored;
    MergeStats {
        restored,
        existing,
        dropped,
    }
}

/// F-50：历史文档序列化 + 上限硬闸（`trim_doc` 后再量字节数）。
/// 与 `read_history` 的 32 MiB 上限同一条线：超限不落盘，保留旧文件（下一次读不会把
/// 旧档隔离；也不把超限文档写进去再被隔离）。
fn serialize_history_checked(doc: &HistoryDoc, max_bytes: u64) -> Result<Vec<u8>, String> {
    let mut bounded = doc.clone();
    trim_doc(&mut bounded);
    let bytes = serde_json::to_vec(&bounded).map_err(|e| format!("序列化对话历史失败: {e}"))?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!(
            "对话历史超过大小上限（{} 字节 > {} 字节），没有写入；请清理历史后重试",
            bytes.len(),
            max_bytes
        ));
    }
    Ok(bytes)
}

/// 原子写（tmp + rename，同 storage.rs 纪律）。调用方必须已持 HISTORY_LOCK
fn write_history(app: &AppHandle, doc: &HistoryDoc) -> Result<(), String> {
    // P2-2 + F-50：写前 trim + 32 MiB 硬闸（超限直接拒绝，旧文件不变）
    let bytes = serialize_history_checked(doc, MAX_HISTORY_FILE_BYTES)?;
    let path = history_path(app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("写历史临时文件失败: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("替换历史文件失败: {e}"))?;
    Ok(())
}

/// title 从消息列表派生：首条 user 消息前 24 字；没有 user 消息（异常输入）给中性兜底
fn title_from(messages: &[HistoryMsg]) -> String {
    let first_user = messages
        .iter()
        .find(|m| m.role == "user")
        .map(|m| m.content.trim())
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

/// F-58：是不是「真人输入」的 user —— 工具结果在历史里被投影成 user + 固定前缀，
/// 它们不是本轮新问题，不能当 merge 的起点。
fn is_real_user(m: &HistoryMsg) -> bool {
    m.role == "user" && m.tool_call_id.is_none() && !m.content.starts_with("（工具结果）")
}

/// 工具续轮的 incoming 尾部是否带工具协议消息（assistant.tool_calls / 投影工具结果）。
/// 用来和「用户新问一句」区分：后者即使回复文字与上一条相同，也不能拿旧 assistant 当锚点。
fn has_tool_protocol(msgs: &[HistoryMsg]) -> bool {
    msgs.iter().any(|m| {
        m.tool_calls.is_some()
            || m.tool_call_id.is_some()
            || (m.role == "user" && m.content.starts_with("（工具结果）"))
    })
}

/// 把本次请求的消息并入已有 transcript：只追加本次请求尚未落盘的那段尾部。
///
/// C12 前这里直接 `existing.messages = msgs`；而 `ai_chat` 收到的是前端压缩后的窗口
/// （system 摘要 + 最近若干轮 + 本轮 user）——于是每压缩一次，磁盘上的更早原文就被
/// 静默覆盖。现有规则：
/// 1. 新会话原样落盘本次请求（含首条 system）；
/// 2. 已有历史最后一条不是 assistant（user / 投影工具 user / system）且能在 incoming 里
///    按 `(role, content, tool_call_id)` 精确找到 → 从它之后接（典型：工具首轮空 assistant
///    只落了 user，下一轮续跑从该 user 之后接 assistant 工具调用 + 工具结果 + 最终回复）；
/// 3. 已有历史最后一条是 assistant、且 incoming 最后一个真 user 起的尾部**带工具协议**时：
///    从尾部里找与上一条 assistant 对应的那条（`tool_calls` 一致，或上一条还没有
///    `tool_calls` 而这一条补齐了）：用 incoming 里带工具步骤/调用的版本替换已有末尾，
///    再接上它之后的工具结果与最终回复。避免「首轮有开场白 + 工具调用」被落成两条
///    assistant / 重复一条 user；
/// 4. 否则从 incoming 最后一个「真 user」（非投影工具结果）起接 —— 工具续轮里投影的
///    `（工具结果）` user 不再抢走边界，assistant + 全部工具结果都能落盘；
/// 5. **不做内容幂等**：重复内容可能是合法的新一轮，不靠字符串相等去重；assistant 原文与
///    前端剥 `@@act` 后的正文可能不同，所以不拿 assistant 内容当锚点。
fn merge_messages(existing: &[HistoryMsg], incoming: &[HistoryMsg]) -> Vec<HistoryMsg> {
    if existing.is_empty() {
        return incoming.to_vec();
    }
    let last = existing.last().expect("existing non-empty");
    if last.role != "assistant" {
        if let Some(i) = incoming.iter().rposition(|m| {
            m.role == last.role && m.content == last.content && m.tool_call_id == last.tool_call_id
        }) {
            let mut out = existing.to_vec();
            out.extend(incoming[i + 1..].iter().cloned());
            return out;
        }
    }
    let Some(start) = incoming.iter().rposition(is_real_user) else {
        return existing.to_vec();
    };
    if last.role == "assistant" && has_tool_protocol(&incoming[start..]) {
        // incoming 里最后一条真 user 起的尾部若有工具协议，上一条 assistant（开场白）
        // 会被前端重整成带 tool_calls / tool_steps 的同一个气泡；对齐到它后只接尾巴。
        if let Some(i) = incoming[start..].iter().rposition(|m| {
            m.role == "assistant"
                && m.content.trim() == last.content.trim()
                && (m.tool_calls == last.tool_calls
                    || (last.tool_calls.is_none() && m.tool_calls.is_some()))
        }) {
            let at = start + i;
            let mut out = existing[..existing.len() - 1].to_vec();
            out.extend(incoming[at..].iter().cloned());
            return out;
        }
    }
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
    messages: &[HistoryMsg],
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
        .map(|m| HistoryMsg {
            ts: now,
            usage: None,
            ..m.clone()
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
                trimmed: 0,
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
            trimmed: c.trimmed,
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

/// F-47：列出 `ai/history.corrupt-<数字>.json` 坏档留档（新 → 旧）。
#[tauri::command]
pub fn ai_history_corrupt_list(app: AppHandle) -> Result<Vec<CorruptHistoryInfo>, String> {
    let dir = ai_dir(&app)?;
    let entries = fs::read_dir(&dir).map_err(|e| format!("读坏档留档目录失败: {e}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(at) = parse_corrupt_at(&name) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        out.push(CorruptHistoryInfo {
            name,
            at,
            size: meta.len(),
        });
    }
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

/// F-47：读留档原文前先量字节数（与 `read_history` 的 32 MiB 上限同一条线）——
/// 超限文件不解进内存、不通过 IPC 传给前端，直接给可执行的人话（去数据目录手工处理）。
fn read_corrupt_text_checked(path: &std::path::Path) -> Result<String, String> {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err("找不到这份坏档留档".to_string())
        }
        Err(e) => return Err(format!("读坏档留档失败: {e}")),
    };
    if meta.len() > MAX_HISTORY_FILE_BYTES {
        return Err(format!(
            "这份留档有 {} 字节，超过历史文件 32 MiB 上限，界面不读取 / 不恢复；请直接从数据目录打开该文件手工抢救",
            meta.len()
        ));
    }
    match fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err("找不到这份坏档留档".to_string()),
        Err(e) => Err(format!("读坏档留档失败: {e}")),
    }
}

/// F-47：读一份坏档留档的原文（供前端导出；文件名严格校验 + 32 MiB 上限）。
#[tauri::command]
pub fn ai_history_corrupt_read(app: AppHandle, name: String) -> Result<String, String> {
    let path = corrupt_path(&app, &name)?;
    read_corrupt_text_checked(&path)
}

/// F-47：尝试把坏档留档恢复进当前历史 —— 能解析（含逐条抢救）才合并；同 id 以当前为准；
/// 原子写成功后才把留档改名 `.restored.json`。
/// 忠实统计：`restored` 只算 trim 后仍在历史里的新增；全坏条目 / 全被上限丢弃 → 报错且不动盘；
/// 部分解析失败或部分被上限丢弃 → 写盘但**保留留档**（仍可导出 / 再次尝试）。
#[tauri::command]
pub fn ai_history_corrupt_restore(
    app: AppHandle,
    name: String,
) -> Result<HistoryRestoreOut, String> {
    let _guard = HISTORY_LOCK.lock().unwrap();
    let path = corrupt_path(&app, &name)?;
    let text = read_corrupt_text_checked(&path)?;
    let raw_count = archive_raw_count(&text);
    let Some(recovered) = parse_history(&text) else {
        return Err(
            "这份留档不是能解析的对话历史（JSON 已损坏或不是历史格式），无法自动恢复；可以先导出原文再手工抢救"
                .to_string(),
        );
    };
    let parsed_count = recovered.conversations.len();
    let raw_count = raw_count.unwrap_or(parsed_count);
    let malformed = raw_count.saturating_sub(parsed_count);
    if raw_count > 0 && parsed_count == 0 {
        return Err(format!(
            "留档里有 {raw_count} 条对话，但都解析不出来（条目字段损坏），无法自动恢复；可以先导出原文再手工抢救"
        ));
    }
    let mut doc = read_history(&app)?;
    let stats = merge_recovered(&mut doc, recovered);
    if stats.restored == 0 && stats.dropped > 0 {
        return Err(format!(
            "当前历史已达 {MAX_CONVERSATIONS} 条上限，留档里的对话都比当前历史更旧，没能恢复（留档仍在）"
        ));
    }
    // F-50：write_history 已有同口径硬闸；这里先量一次是为了给恢复场景更具体的提示
    // （说明留档仍在、应先清理当前历史或导出留档），避免把恢复失败写成通用写失败。
    let mut bounded = doc.clone();
    trim_doc(&mut bounded);
    let bytes = serde_json::to_vec(&bounded).map_err(|e| format!("序列化对话历史失败: {e}"))?;
    if bytes.len() as u64 > MAX_HISTORY_FILE_BYTES {
        return Err(format!(
            "恢复后历史会超过 32 MiB 上限（合并后 {} 字节），没有写入；留档仍在，请先清理当前历史或导出留档后手工处理",
            bytes.len()
        ));
    }
    write_history(&app, &doc)?;
    let total = doc.conversations.len();
    if malformed == 0 && stats.dropped == 0 {
        let target = path.with_file_name(format!("{name}.restored.json"));
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        // 留档改名失败不影响已恢复的数据（下次列表仍会看到它，可再次恢复——同 id 不会重复）
        let _ = fs::rename(&path, &target);
    }
    Ok(HistoryRestoreOut {
        restored: stats.restored,
        existing: stats.existing,
        dropped: stats.dropped,
        malformed,
        total,
    })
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
            tool_calls: None,
            tool_call_id: None,
            tool_steps: None,
        }
    }

    #[test]
    fn f58_工具轮落盘保留工具调用步骤与全部工具结果() {
        let tool_calls = serde_json::json!([
            {"id":"c1","type":"function","function":{"name":"context_read","arguments":"{}"}},
            {"id":"c2","type":"function","function":{"name":"context_read","arguments":"{\"q\":\"x\"}"}}
        ]);
        let tool_steps = serde_json::json!([
            {"id":"c1","name":"context_read","round":1,"step":"ok","result":"一","error":null,"args":{}},
            {"id":"c2","name":"context_read","round":1,"step":"fail","result":null,"error":"没读成","args":{"q":"x"}}
        ]);
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
        ];
        let mut assistant = msg("assistant", "");
        assistant.tool_calls = Some(tool_calls.clone());
        assistant.tool_steps = Some(tool_steps.clone());
        let mut r1 = msg("user", "（工具结果）调用「读」：一");
        r1.tool_call_id = Some("c1".into());
        let mut r2 = msg("user", "（工具结果）调用「读」：失败（没读成）");
        r2.tool_call_id = Some("c2".into());
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            assistant,
            r1,
            r2,
            msg("assistant", "a2"),
        ];
        let out = merge_messages(&existing, &incoming);
        assert_eq!(out.len(), existing.len() + 4);
        assert_eq!(out.iter().filter(|m| m.content == "u2").count(), 1);
        let got_tool = out
            .iter()
            .find(|m| m.tool_calls.is_some())
            .expect("assistant 工具调用落盘");
        assert_eq!(got_tool.tool_calls.as_ref(), Some(&tool_calls));
        assert_eq!(got_tool.tool_steps.as_ref(), Some(&tool_steps));
        let ids: Vec<_> = out
            .iter()
            .filter_map(|m| m.tool_call_id.as_deref())
            .collect();
        assert_eq!(ids, vec!["c1", "c2"]);
        assert_eq!(out.last().unwrap().content, "a2");
    }

    #[test]
    fn f58_新用户工具轮从最后真user起接且不把投影工具结果当边界() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "a1"),
        ];
        let mut assistant = msg("assistant", "");
        assistant.tool_calls = Some(serde_json::json!([]));
        let mut r1 = msg("user", "（工具结果）r1");
        r1.tool_call_id = Some("c1".into());
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u1"),
            msg("assistant", "a1"),
            msg("user", "u2"),
            assistant,
            r1,
            msg("assistant", "a2"),
        ];
        let out = merge_messages(&existing, &incoming);
        let tail: Vec<_> = out[existing.len()..]
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            tail,
            vec![
                ("user", "u2"),
                ("assistant", ""),
                ("user", "（工具结果）r1"),
                ("assistant", "a2"),
            ]
        );
    }

    #[test]
    fn f58_开场白加工具调用不重复user且补齐工具步骤() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "帮我查"),
            msg("assistant", "我先读一下资料。"),
        ];
        let mut assistant = msg("assistant", "我先读一下资料。");
        assistant.tool_calls = Some(serde_json::json!([
            {"id":"c1","type":"function","function":{"name":"context_read","arguments":"{}"}}
        ]));
        assistant.tool_steps = Some(serde_json::json!([
            {"id":"c1","name":"context_read","round":1,"step":"ok","result":"一","error":null,"args":{}}
        ]));
        let mut r1 = msg("user", "（工具结果）调用「读」：一");
        r1.tool_call_id = Some("c1".into());
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "帮我查"),
            assistant,
            r1,
            msg("assistant", "查到了。"),
        ];
        let out = merge_messages(&existing, &incoming);
        let tail: Vec<_> = out[2..]
            .iter()
            .map(|m| (m.role.as_str(), m.content.as_str()))
            .collect();
        assert_eq!(
            tail,
            vec![
                ("assistant", "我先读一下资料。"),
                ("user", "（工具结果）调用「读」：一"),
                ("assistant", "查到了。"),
            ]
        );
        let enriched = &out[2];
        assert!(enriched.tool_calls.is_some());
        assert!(enriched.tool_steps.is_some());
        assert_eq!(out.iter().filter(|m| m.content == "帮我查").count(), 1);
    }

    #[test]
    fn f58_普通新提问的相同回复不会被旧assistant锚点吞掉() {
        let existing = vec![
            msg("system", "旧 system"),
            msg("user", "u1"),
            msg("assistant", "好的。"),
        ];
        let incoming = vec![
            msg("system", "摘要"),
            msg("user", "u1"),
            msg("assistant", "好的。"),
            msg("user", "u2"),
            msg("assistant", "好的。"),
        ];
        let out = merge_messages(&existing, &incoming);
        assert_eq!(out.len(), 5);
        assert_eq!(out[3].content, "u2");
        assert_eq!(out[4].content, "好的。");
    }

    #[test]
    fn f58_旧档缺工具字段可读且序列化不写空键() {
        let old = r#"{"role":"user","content":"旧消息","ts":1}"#;
        let m: HistoryMsg = serde_json::from_str(old).unwrap();
        assert!(m.tool_calls.is_none());
        assert!(m.tool_call_id.is_none());
        assert!(m.tool_steps.is_none());
        let s = serde_json::to_string(&m).unwrap();
        assert!(!s.contains("tool"));
        assert_eq!(s, r#"{"role":"user","content":"旧消息","ts":1}"#);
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
            msg("system", "你是助手"),
            msg("user", "帮我把这份会议纪要整理成三条要点，控制在两百字以内"),
        ];
        let title = title_from(&msgs);
        assert_eq!(title.chars().count(), TITLE_MAX_CHARS + 1); // 24 字 + 省略号
        assert!(title.starts_with("帮我把这份会议纪要"));
        assert!(title.ends_with('…'));
    }

    #[test]
    fn title_短消息不截断() {
        let msgs = vec![msg("user", "你好")];
        assert_eq!(title_from(&msgs), "你好");
    }

    #[test]
    fn title_没有user消息给中性兜底() {
        assert_eq!(title_from(&[]), "新对话");
        let only_system = vec![msg("system", "x")];
        assert_eq!(title_from(&only_system), "新对话");
        // 空 user 内容也走兜底，不出空 title
        let empty_user = vec![msg("user", "   ")];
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
                trimmed: 0,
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
        // F-64：被裁掉的 3 条累计记在 trimmed 上；再次 trim 不会重复累计
        assert_eq!(doc.conversations[0].trimmed, 3);
        trim_doc(&mut doc);
        assert_eq!(doc.conversations[0].trimmed, 3);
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

    #[test]
    fn f47_坏档文件名只认固定前缀加纯数字时间戳() {
        assert_eq!(
            parse_corrupt_at("history.corrupt-1700000000.json"),
            Some(1_700_000_000)
        );
        assert_eq!(parse_corrupt_at("history.corrupt-0.json"), Some(0));
        for bad in [
            "history.json",
            "history.corrupt-.json",
            "history.corrupt-1700000000.json.restored.json",
            "history.corrupt-1700000000.restored.json",
            "history.corrupt-abc.json",
            "history.corrupt-1700000000.JSON",
            "../history.corrupt-1700000000.json",
            "history.corrupt-1700000000.json/../x",
            "history.corrupt-123456789012345678901.json",
            "xhistory.corrupt-1.json",
        ] {
            assert!(parse_corrupt_at(bad).is_none(), "{bad} 应被拒");
        }
        // 全坏条目的数组也要能数出原始条数（供「全坏 → 不恢复」判断）
        assert_eq!(
            archive_raw_count(r#"{"conversations":[{"id":1}]}"#),
            Some(1)
        );
        assert_eq!(archive_raw_count(r#"{"conversations":[]}"#), Some(0));
        assert_eq!(archive_raw_count("{oops"), None);
    }

    #[test]
    fn f47_恢复合并同id以当前为准并追加缺失再trim() {
        let mut current = HistoryDoc {
            conversations: vec![Conversation {
                id: "c1".into(),
                title: "当前版本".into(),
                updated_at: 100,
                messages: vec![msg("user", "now")],
                trimmed: 0,
            }],
        };
        let recovered = HistoryDoc {
            conversations: vec![
                Conversation {
                    id: "c1".into(),
                    title: "旧版本".into(),
                    updated_at: 1,
                    messages: vec![msg("user", "old")],
                    trimmed: 0,
                },
                Conversation {
                    id: "c2".into(),
                    title: "恢复进来".into(),
                    updated_at: 50,
                    messages: vec![msg("user", "recovered")],
                    trimmed: 0,
                },
            ],
        };
        let stats = merge_recovered(&mut current, recovered);
        assert_eq!(
            stats,
            MergeStats {
                restored: 1,
                existing: 1,
                dropped: 0
            },
            "同 id 的 c1 不算新增，记 existing"
        );
        assert_eq!(current.conversations.len(), 2);
        assert_eq!(current.conversations[0].title, "当前版本");
        assert_eq!(current.conversations[1].id, "c2");

        // 超上限时 trim 掉最旧的（当前与恢复合并后一起按 updated_at 排序截断）
        let mut full = HistoryDoc::default();
        for i in 0..MAX_CONVERSATIONS {
            full.conversations.push(Conversation {
                id: format!("old{i}"),
                title: "old".into(),
                updated_at: i as u64,
                messages: vec![],
                trimmed: 0,
            });
        }
        let recovered2 = HistoryDoc {
            conversations: vec![Conversation {
                id: "newest".into(),
                title: "new".into(),
                updated_at: 999,
                messages: vec![],
                trimmed: 0,
            }],
        };
        assert_eq!(
            merge_recovered(&mut full, recovered2),
            MergeStats {
                restored: 1,
                existing: 0,
                dropped: 0
            }
        );
        assert_eq!(full.conversations.len(), MAX_CONVERSATIONS);
        assert!(full.conversations.iter().any(|c| c.id == "newest"));
        assert!(!full.conversations.iter().any(|c| c.id == "old0"));

        // 新增的比当前 200 条都旧 ⇒ 被 trim 立刻丢掉：restored 必须是 0、dropped 记 1
        let mut full2 = HistoryDoc::default();
        for i in 0..MAX_CONVERSATIONS {
            full2.conversations.push(Conversation {
                id: format!("cur{i}"),
                title: "cur".into(),
                updated_at: 100 + i as u64,
                messages: vec![],
                trimmed: 0,
            });
        }
        let old = HistoryDoc {
            conversations: vec![Conversation {
                id: "ancient".into(),
                title: "old".into(),
                updated_at: 1,
                messages: vec![],
                trimmed: 0,
            }],
        };
        assert_eq!(
            merge_recovered(&mut full2, old),
            MergeStats {
                restored: 0,
                existing: 0,
                dropped: 1
            }
        );
        assert!(!full2.conversations.iter().any(|c| c.id == "ancient"));
    }

    #[test]
    fn f50_历史序列化超上限返回错误且不产生字节() {
        let doc = HistoryDoc {
            conversations: vec![Conversation {
                id: "c1".into(),
                title: "t".into(),
                updated_at: 1,
                messages: vec![HistoryMsg {
                    role: "user".into(),
                    content: "字".repeat(200),
                    ts: 0,
                    usage: None,
                    tool_calls: None,
                    tool_call_id: None,
                    tool_steps: None,
                }],
                trimmed: 0,
            }],
        };
        assert!(serialize_history_checked(&doc, 50).is_err());
        assert!(serialize_history_checked(&doc, 50)
            .unwrap_err()
            .contains("没有写入"));
        // 上限内的同一份文档可正常序列化并读回
        let bytes = serialize_history_checked(&doc, MAX_HISTORY_FILE_BYTES).unwrap();
        let back: HistoryDoc = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back.conversations.len(), 1);
        assert_eq!(back.conversations[0].messages.len(), 1);
    }

    #[test]
    fn f50_历史序列化先trim再判上限() {
        let mut doc = HistoryDoc::default();
        for i in 0..(MAX_CONVERSATIONS + 5) {
            doc.conversations.push(Conversation {
                id: format!("c{i}"),
                title: "t".into(),
                updated_at: i as u64,
                messages: vec![HistoryMsg {
                    role: "user".into(),
                    content: "x".into(),
                    ts: 0,
                    usage: None,
                    tool_calls: None,
                    tool_call_id: None,
                    tool_steps: None,
                }],
                trimmed: 0,
            });
        }
        let bytes = serialize_history_checked(&doc, MAX_HISTORY_FILE_BYTES).unwrap();
        let back: HistoryDoc = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back.conversations.len(), MAX_CONVERSATIONS);
    }
}
