//! F-37：技能域（`modulo.skills.v1`）的 Rust 写路径。
//!
//! 校验与 `skills.ts` 纯层同口径：12 条上限、名字 40 码点、正文双闸门（≤1200 码点且
//! ≤1200 UTF-16 单元，超长整条拒收、不截断）、CRLF 归一、NUL 拒收、同名拒收；
//! id `s<now base36><idx>` 撞号让位。命令返回 `{skills, rejected}`，拒收文案与界面一致。

use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use tauri::AppHandle;

use crate::storage::{read_doc_raw, write_doc_raw};

pub const SKILL_DOC_KEY: &str = "modulo.skills.v1";
pub const SKILL_MAX: usize = 12;
pub const SKILL_TEXT_MAX: usize = 1200;
pub const SKILL_UNITS_MAX: usize = 1200;
pub const SKILL_NAME_MAX: usize = 40;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub text: String,
    pub chars: usize,
    pub added_at: Number,
}

#[derive(Clone, Debug, Deserialize)]
pub struct PickedSkill {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct SkillsResult {
    pub skills: Vec<Skill>,
    pub rejected: Vec<String>,
}

#[derive(Serialize)]
struct SkillsOut<'a> {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    skills: &'a [Skill],
}

fn point_count(s: &str) -> usize {
    s.chars().count()
}

fn within_limits(s: &str) -> bool {
    point_count(s) <= SKILL_TEXT_MAX && s.encode_utf16().count() <= SKILL_UNITS_MAX
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_else(|_| "0".to_string())
}

fn new_skill_id(now_ms: u64, idx: usize, taken: &[Skill]) -> String {
    let base = format!("s{}{}", base36(now_ms), idx);
    if !taken.iter().any(|s| s.id == base) {
        return base;
    }
    let mut n = 1u64;
    loop {
        let id = format!("{base}-{n}");
        if !taken.iter().any(|s| s.id == id) {
            return id;
        }
        n += 1;
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn clean_one(v: &Value, taken: &mut HashSet<String>) -> Option<Skill> {
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || taken.contains(id) {
        return None;
    }
    let name_raw = o.get("name")?.as_str()?;
    if name_raw.trim().is_empty() {
        return None;
    }
    let name = name_raw.trim();
    if point_count(name) > SKILL_NAME_MAX {
        return None;
    }
    let text_raw = o.get("text")?.as_str()?;
    if text_raw.contains('\0') {
        return None;
    }
    let text = text_raw.replace("\r\n", "\n");
    if text.trim().is_empty() || !within_limits(&text) {
        return None;
    }
    taken.insert(id.to_string());
    let chars = point_count(&text);
    let added_at = match o.get("addedAt") {
        Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => n.clone(),
        _ => Number::from(0),
    };
    Some(Skill {
        id: id.to_string(),
        name: name.to_string(),
        text,
        chars,
        added_at,
    })
}

fn clean_skills(list: &[Value]) -> Vec<Skill> {
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    for v in list {
        if let Some(s) = clean_one(v, &mut taken) {
            out.push(s);
        }
        if out.len() >= SKILL_MAX {
            break;
        }
    }
    out
}

pub fn parse_skills(raw: Option<&str>) -> Vec<Skill> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    match v.get("skills").and_then(Value::as_array) {
        Some(list) => clean_skills(list),
        None => Vec::new(),
    }
}

pub fn serialize_skills(skills: &[Skill]) -> String {
    let out = SkillsOut {
        schema_version: 1,
        skills: &skills[..skills.len().min(SKILL_MAX)],
    };
    serde_json::to_string(&out).unwrap_or_else(|_| r#"{"schemaVersion":1,"skills":[]}"#.to_string())
}

pub fn add_skills(existing: &[Skill], picked: &[PickedSkill], now_ms: u64) -> SkillsResult {
    let mut out = existing.to_vec();
    let mut rejected = Vec::new();
    for (i, p) in picked.iter().enumerate() {
        let name = p.name.trim();
        if name.is_empty() {
            rejected.push("有一条没有名字，先没存".to_string());
            continue;
        }
        if point_count(name) > SKILL_NAME_MAX {
            let head: String = name.chars().take(10).collect();
            rejected.push(format!(
                "「{head}…」名字太长（上限 {SKILL_NAME_MAX} 字），请改短再存"
            ));
            continue;
        }
        if out.iter().any(|s| s.name == name) {
            rejected.push(format!("「{name}」已经有这条技能了"));
            continue;
        }
        if out.len() >= SKILL_MAX {
            rejected.push(format!("最多 {SKILL_MAX} 条技能，「{name}」先没存"));
            continue;
        }
        let body = p.text.replace("\r\n", "\n");
        if body.trim().is_empty() {
            rejected.push(format!("「{name}」是空的，没有可存的内容"));
            continue;
        }
        if body.contains('\0') {
            rejected.push(format!("「{name}」不像文本（读到了二进制内容）"));
            continue;
        }
        if !within_limits(&body) {
            rejected.push(format!(
                "「{name}」太长（上限 {SKILL_TEXT_MAX} 字），请改短再存"
            ));
            continue;
        }
        let chars = point_count(&body);
        let id = new_skill_id(now_ms, i, &out);
        out.push(Skill {
            id,
            name: name.to_string(),
            text: body,
            chars,
            added_at: Number::from((now_ms / 1000) as i64),
        });
    }
    SkillsResult {
        skills: out,
        rejected,
    }
}

pub fn edit_skill_text(skills: &[Skill], id: &str, text: &str) -> SkillsResult {
    let mut out = skills.to_vec();
    let Some(idx) = out.iter().position(|s| s.id == id) else {
        return SkillsResult {
            skills: out,
            rejected: vec!["这条技能已经不在了（可能刚被删）".to_string()],
        };
    };
    let body = text.replace("\r\n", "\n");
    if body.trim().is_empty() {
        return SkillsResult {
            skills: out,
            rejected: vec!["正文是空的，没有可保存的内容".to_string()],
        };
    }
    if body.contains('\0') {
        return SkillsResult {
            skills: out,
            rejected: vec!["不像文本（读到了二进制内容）".to_string()],
        };
    }
    if !within_limits(&body) {
        return SkillsResult {
            skills: out,
            rejected: vec![format!("太长（上限 {SKILL_TEXT_MAX} 字），请改短再存")],
        };
    }
    let chars = point_count(&body);
    out[idx].text = body;
    out[idx].chars = chars;
    SkillsResult {
        skills: out,
        rejected: Vec::new(),
    }
}

pub fn remove_skill(skills: &[Skill], id: &str) -> SkillsResult {
    SkillsResult {
        skills: skills.iter().filter(|s| s.id != id).cloned().collect(),
        rejected: Vec::new(),
    }
}

pub fn replace_skills(values: &[Value]) -> SkillsResult {
    let head: Vec<Value> = values.iter().take(SKILL_MAX).cloned().collect();
    SkillsResult {
        skills: clean_skills(&head),
        rejected: Vec::new(),
    }
}

fn load(app: &AppHandle) -> Result<Vec<Skill>, String> {
    let raw = read_doc_raw(app, SKILL_DOC_KEY)?;
    Ok(parse_skills(raw.as_deref()))
}

fn commit(app: &AppHandle, skills: &[Skill]) -> Result<(), String> {
    write_doc_raw(app, SKILL_DOC_KEY, &serialize_skills(skills))
}

#[tauri::command]
pub fn skills_add(app: AppHandle, picked: Vec<PickedSkill>) -> Result<SkillsResult, String> {
    let skills = load(&app)?;
    let res = add_skills(&skills, &picked, now_ms());
    if res.skills.len() != skills.len() {
        commit(&app, &res.skills)?;
    }
    Ok(res)
}

#[tauri::command]
pub fn skills_edit(app: AppHandle, id: String, text: String) -> Result<SkillsResult, String> {
    let skills = load(&app)?;
    let res = edit_skill_text(&skills, &id, &text);
    if res.rejected.is_empty() {
        commit(&app, &res.skills)?;
    }
    Ok(res)
}

#[tauri::command]
pub fn skills_remove(app: AppHandle, id: String) -> Result<SkillsResult, String> {
    let skills = load(&app)?;
    let res = remove_skill(&skills, &id);
    commit(&app, &res.skills)?;
    Ok(res)
}

#[tauri::command]
pub fn skills_clear(app: AppHandle) -> Result<SkillsResult, String> {
    let res = SkillsResult::default();
    commit(&app, &res.skills)?;
    Ok(res)
}

#[tauri::command]
pub fn skills_replace(app: AppHandle, skills: Vec<Value>) -> Result<SkillsResult, String> {
    let res = replace_skills(&skills);
    commit(&app, &res.skills)?;
    Ok(res)
}

#[cfg(test)]
#[path = "skills_tests.rs"]
mod tests;
