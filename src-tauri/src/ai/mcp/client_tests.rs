//! `client` 的真子进程用例（F4c-2 补强）。单独成文件是因为 `client.rs` 已贴着
//! 「单文件 ≤300 行」的纪律，四条用例塞进去会越线；`#[path]` 声明让它仍挂在
//! `client::tests` 下，能直接摸到私有的 `session_for` 与 `McpState`。
//!
//! 全部跑真 node 子进程（`tests/fixtures/fake-mcp-server.js`），不用 mock：这里要验的
//! 就是 spawn / 管道 / EOF / 超时 kill 本身。假 server 的路径用 `CARGO_MANIFEST_DIR`
//! 拼绝对路径，不依赖 cwd。
//!
//! 用 `#[test]` + 自建 runtime，而不是 `#[tokio::test]`。
//!
//! **理由已经变了，记在这里免得后来人照抄一段过期解释**：2026-11-18 之前 `docs-check`
//! 只认字面 `#[test]`，写 `#[tokio::test]` 就是「cargo 数得到、脚本数不到」，facts 行只能
//! 写假数 —— 那时不用它**是被门禁口径逼的**。现在 `countRustTests` 两种写法都认，
//! 这条约束已经解除；仍然按老写法写，纯粹因为这里的用例都是 `block_on(...)` 串行跑，
//! 多一个 async 属性只会让「哪条用例占了多久」更难看清，而计数口径不再是理由了。

use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::ops::{call_impl, call_impl_with, list_impl, list_impl_with};
use super::{gate, session_for, shape_call, McpState};
use crate::ai::mcp::pure::{self, ServerCfg};
use crate::ai::mcp::views::parse_call_tool_result;
use crate::ai::mcp::wire::Session;

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/fake-mcp-server.js"
);

fn cfg(mode: &str) -> ServerCfg {
    ServerCfg {
        id: "s1".to_string(),
        name: "假服务".to_string(),
        command: "node".to_string(),
        args: vec![FIXTURE.to_string(), format!("--mode={mode}")],
        enabled: true,
        env: Default::default(),
    }
}

/// 在 `--mode=ok` 基础上追加参数（`--tools=` / `--counter=`）。
fn cfg_with(extra: &[&str]) -> ServerCfg {
    let mut args = vec![FIXTURE.to_string(), "--mode=ok".to_string()];
    args.extend(extra.iter().map(|x| x.to_string()));
    ServerCfg {
        id: "s1".to_string(),
        name: "假服务".to_string(),
        command: "node".to_string(),
        args,
        enabled: true,
        env: Default::default(),
    }
}

fn doc(servers: Vec<ServerCfg>) -> pure::McpDoc {
    pure::McpDoc {
        gate: true,
        servers,
    }
}

/// 每个用例一个多线程 runtime：`hang` 那条到点后要 `kill` + `wait`（几毫秒），
/// 用多线程 flavor 不必担心把唯一的 worker 占住。
fn block_on<F: Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("测试 runtime 应当能起来")
        .block_on(f)
}

/// 每次先删掉旧文件：同一个测试重复跑时计数不会累加。
fn counter_path(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "modulo-f4c2-counter-{}-{tag}.log",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&p);
    p
}

/// 并发调用同一服务必须复用同一条会话。**第一版这里会是 2**：那时「取表 → 释放锁 →
/// spawn → 再写回」不是原子的，两个调用各起一个进程、后写的覆盖前者。
#[test]
fn 并发调用同一服务只起一个子进程() {
    block_on(async {
        let counter = counter_path("dup");
        let c = cfg(&format!("counter={}", counter.to_string_lossy()));
        let state = McpState::default();

        let (a, b) = tokio::join!(session_for(&state, &c), session_for(&state, &c));
        let a = a.expect("第一次取会话应当成功");
        let b = b.expect("第二次取会话应当成功");
        assert!(Arc::ptr_eq(&a, &b), "并发调用应当拿到同一条会话");

        let lines = std::fs::read_to_string(&counter).expect("假 server 应当写下 initialize 次数");
        assert_eq!(
            lines.lines().count(),
            1,
            "同一个服务被起了多个子进程（槽位串行没生效）"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

#[test]
fn 服务进程退出时报_eof() {
    block_on(async {
        let c = cfg("eof");
        let mut s = Session::spawn(&c).expect("进程应当能起来");
        let err = s
            .ensure_ready()
            .await
            .expect_err("读到 initialize 就退出的服务不可能握手成功");
        assert!(
            err.contains("关掉了 stdout"),
            "错误里应当说明 stdout 被关：{err}"
        );
    })
}

/// 超时 = 这个会话废了：`kill` + `wait` 收尸、phase 置 Failed。重建判据靠 phase，
/// 所以这里同时断言 `is_failed()` 与 `alive() == false`。
#[test]
fn 超时会杀进程并把会话判死() {
    block_on(async {
        let c = cfg("hang");
        let mut s =
            Session::spawn_with_timeout(&c, Duration::from_millis(200)).expect("进程应当能起来");
        let err = s.ensure_ready().await.expect_err("不回话的服务应当超时");
        assert!(err.contains("没回话"), "错误里应当说明超时：{err}");
        assert!(s.is_failed(), "超时之后会话必须判死（重建判据靠 phase）");
        assert!(!s.alive(), "超时之后进程必须已被收尸（不留僵尸）");
    })
}

#[test]
fn 非_json_帧报数据不合法() {
    block_on(async {
        let c = cfg("garbage");
        let mut s = Session::spawn(&c).expect("进程应当能起来");
        let err = s
            .ensure_ready()
            .await
            .expect_err("非 JSON 帧不可能握手成功");
        assert!(err.contains("不合法"), "错误里应当说明数据不合法：{err}");
    })
}

/// 顺序复用：与上面的并发用例互补 —— 那条测「同一时刻抢同一槽位」，这条测「前后三次
/// 调用拿到同一条会话、没有悄悄再起进程」。
#[test]
fn 顺序重复_session_for_只起一个子进程() {
    block_on(async {
        let counter = counter_path("seq");
        let c = cfg(&format!("counter={}", counter.to_string_lossy()));
        let state = McpState::default();
        let a = session_for(&state, &c).await.expect("第一次取会话应当成功");
        let b = session_for(&state, &c).await.expect("第二次取会话应当成功");
        let d = session_for(&state, &c).await.expect("第三次取会话应当成功");
        assert!(
            Arc::ptr_eq(&a, &b) && Arc::ptr_eq(&b, &d),
            "顺序三次调用应当拿到同一条会话"
        );
        let lines = std::fs::read_to_string(&counter).expect("假 server 应当写下 initialize 次数");
        assert_eq!(
            lines.lines().count(),
            1,
            "顺序复用时重复起了子进程（counter 文件多于一行）"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// 确认记录幂等，但**绑定的是启动配置**：同一份配置重复确认不产生新状态；换配置后旧确认失效。
#[test]
fn mcp_confirm_幂等且绑定启动配置() {
    let state = McpState::default();
    let c = cfg("ok");
    assert!(gate(&state, &c).is_err(), "默认全部未确认");
    for i in 1..=3 {
        state
            .confirmed
            .record(&c)
            .unwrap_or_else(|e| panic!("第 {i} 次确认应当成功：{e}"));
    }
    assert!(gate(&state, &c).is_ok(), "三次确认之后必须是已确认");
    assert!(
        state.confirmed.record(&c).is_ok(),
        "第四次确认仍然 Ok —— 同一指纹重复写入幂等"
    );

    let mut changed = c.clone();
    changed.args.push("--changed".to_string());
    let err = gate(&state, &changed).unwrap_err();
    assert!(
        err.contains("连接配置变过"),
        "换配置后旧确认必须失效：{err}"
    );
    state.confirmed.record(&changed).expect("重新确认应当成功");
    assert!(gate(&state, &changed).is_ok(), "重新确认后新配置放行");
}

/// F-17：同一 id 换了 command/args，`session_for` 必须丢弃旧会话、起新进程；
/// 否则旧进程会顶着新配置继续跑，工具清单也会张冠李戴。
#[test]
fn 配置变更重建子进程() {
    block_on(async {
        let counter = counter_path("cfgchange");
        let a = cfg(&format!("counter={}", counter.to_string_lossy()));
        let state = McpState::default();
        let first = session_for(&state, &a).await.expect("第一次取会话应当成功");

        let mut b = a.clone();
        b.args.push("--changed".to_string());
        let second = session_for(&state, &b)
            .await
            .expect("配置变更后重建应当成功");
        assert!(!Arc::ptr_eq(&first, &second), "配置变了不能复用旧会话");

        let lines = std::fs::read_to_string(&counter).expect("假 server 应当写下 initialize 次数");
        assert_eq!(lines.lines().count(), 2, "两套配置应当各起一次进程");
        let _ = std::fs::remove_file(&counter);
    })
}

/// 同参数连调两次，只比稳定字段（text / isError / truncated / notice）：JSON-RPC 的 id
/// 每次都不同，拿它比就会把「两次真的各跑了一轮」误判成不一致。
#[test]
fn 同参数_mcp_call_连续两次结果一致() {
    block_on(async {
        let c = cfg("ok");
        let state = McpState::default();
        let slot = session_for(&state, &c).await.expect("取会话应当成功");
        let mut s = slot.lock().await;
        let params = pure::call_params("ping", Some(json!({ "x": 1 })));
        let mut outs = Vec::new();
        for i in 1..=2 {
            let v = s
                .request("tools/call", Some(params.clone()))
                .await
                .unwrap_or_else(|e| panic!("第 {i} 次 tools/call 应当成功：{e}"));
            let r = parse_call_tool_result(&v)
                .unwrap_or_else(|e| panic!("第 {i} 次结果形状应当合法：{e}"));
            outs.push(shape_call(r));
        }
        assert_eq!(outs[0].text, "ok", "第一次的正文应当是假 server 的固定值");
        assert_eq!(outs[1].text, "ok", "第二次的正文应当与第一次相同");
        assert_eq!(outs[0].is_error, outs[1].is_error, "isError 两次应当一致");
        assert!(!outs[0].is_error, "假 server 回的是正常结果，不是工具失败");
        assert_eq!(outs[0].truncated, outs[1].truncated, "截断标记两次应当一致");
        assert_eq!(outs[0].notice, outs[1].notice, "提示文案两次应当一致");
    })
}

/// A 的核心 fail-closed：没列过清单就调 —— 拒绝必须发生在起进程之前（counter 文件不出现）。
#[test]
fn allowlist_未列清单拒绝且不起进程() {
    block_on(async {
        let counter = counter_path("allow-nolist");
        let c = cfg_with(&[&format!("--counter={}", counter.to_string_lossy())]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");

        let err = call_impl(&d, &state, "s1", "ping", None)
            .await
            .expect_err("没列过清单必须拒绝");
        assert!(
            err.starts_with("MCP_POLICY:"),
            "策略拒绝必须带稳定前缀（前端据此透传）：{err}"
        );
        assert!(
            err.contains("还没有列过工具清单"),
            "文案要指出先列清单：{err}"
        );
        assert!(
            !counter.exists(),
            "拒绝必须发生在起进程之前，counter 不该出现"
        );
    })
}

/// 列清单后只放行广告过的工具；成功调用复用同一进程（counter = init + 两次 call）。
#[test]
fn allowlist_列清单后放行且只起一个进程() {
    block_on(async {
        let counter = counter_path("allow-ok");
        let c = cfg_with(&[
            "--tools=ping,echo",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");

        let list = list_impl(&d, &state, "s1").await.expect("列清单应当成功");
        assert_eq!(
            list.tools
                .iter()
                .map(|t| t.name.as_str())
                .collect::<Vec<_>>(),
            vec!["ping", "echo"],
            "假服务广告的工具必须原样进入清单"
        );

        let ping = call_impl(&d, &state, "s1", "ping", None)
            .await
            .expect("广告过的工具应当放行");
        assert_eq!(ping.text, "called ping", "结果应当来自假服务");
        let echo = call_impl(&d, &state, "s1", "echo", None)
            .await
            .expect("第二个广告工具也应当放行");
        assert_eq!(echo.text, "called echo");

        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init / call");
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec!["init", "call ping", "call echo"],
            "两次调用必须复用同一进程（只 init 一次）"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// 未广告的工具：拒绝且不新增进程 / 不发 tools/call（counter 行数不变）。
#[test]
fn allowlist_未广告工具拒绝且不再起进程() {
    block_on(async {
        let counter = counter_path("allow-unknown");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        list_impl(&d, &state, "s1").await.expect("列清单应当成功");

        let err = call_impl(&d, &state, "s1", "delete_all", None)
            .await
            .expect_err("没广告的工具必须拒绝");
        assert!(err.starts_with("MCP_POLICY:"), "策略拒绝要带前缀：{err}");
        assert!(
            err.contains("没有广告工具"),
            "文案要指出工具未被广告：{err}"
        );
        assert!(err.contains("delete_all"), "错误里要带被拒的工具名");

        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init");
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec!["init"],
            "拒绝路径不许起第二个进程，也不许发 tools/call"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// 配置变更后旧清单失效：即使重新确认了新配置，没重新列清单也不许调。
#[test]
fn allowlist_配置变更后旧清单失效() {
    block_on(async {
        let counter = counter_path("allow-cfgchange");
        let a = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let state = McpState::default();
        state.confirmed.record(&a).expect("确认应当成功");
        list_impl(&doc(vec![a.clone()]), &state, "s1")
            .await
            .expect("列清单应当成功");

        let mut b = a.clone();
        b.args.push("--changed".to_string());
        let d = doc(vec![b.clone()]);
        state.confirmed.record(&b).expect("重新确认应当成功");
        let err = call_impl(&d, &state, "s1", "ping", None)
            .await
            .expect_err("换配置后旧清单必须失效");
        assert!(err.starts_with("MCP_POLICY:"), "策略拒绝要带前缀：{err}");
        assert!(err.contains("连接配置变过"), "文案要指出配置变更：{err}");

        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init");
        assert_eq!(lines.lines().count(), 1, "拒绝路径不许起新进程");
        let _ = std::fs::remove_file(&counter);
    })
}

/// 复审 I1：`tools/list` 一次失败**不清**上一份成功清单（瞬时故障不该让已确认服务全瘫）。
#[test]
fn allowlist_列清单失败保留旧清单() {
    block_on(async {
        let counter = counter_path("allow-listfail");
        let c = ServerCfg {
            id: "s1".to_string(),
            name: "假服务".to_string(),
            command: "node".to_string(),
            args: vec![
                FIXTURE.to_string(),
                "--mode=list-once".to_string(),
                "--tools=ping".to_string(),
                format!("--counter={}", counter.to_string_lossy()),
            ],
            enabled: true,
            env: Default::default(),
        };
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        list_impl(&d, &state, "s1")
            .await
            .expect("第一次列清单应当成功");

        let err = list_impl(&d, &state, "s1")
            .await
            .expect_err("第二次列清单应当失败（假服务退出）");
        assert!(err.contains("列工具失败"), "错误要说明列清单失败：{err}");
        assert!(
            state.tool_allow.check(&c, "ping").is_ok(),
            "列清单失败不许清掉上一份成功清单"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// F-17 B：原生确认拒绝 —— **预置 allowlist、不 list、不建会话**，拒绝后 counter 文件
/// 根本不该出现（证明确认发生在 `session_for` 之前）；错误带 `MCP_DENY:` 前缀。
#[test]
fn 原生确认拒绝时不起进程也不调工具() {
    block_on(async {
        let counter = counter_path("confirm-deny");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        // 预置 allowlist：不起进程、不列清单，专门把「拒绝在 spawn 之前」暴露出来。
        state.tool_allow.remember(&c, ["ping".to_string()], false);

        let err = call_impl_with(
            &d,
            &state,
            "s1",
            "ping",
            None,
            |cfg: &ServerCfg, tool: &str, args: &Value| {
                assert_eq!(cfg.id, "s1", "确认回调应当收到被调用的服务配置");
                assert_eq!(tool, "ping", "确认回调应当收到被调用的工具名");
                assert_eq!(args, &json!({}), "确认回调应当收到本次参数");
                async {
                    Err::<(), String>("测试：用户在原生确认里点了否".to_string())
                }
            },
        )
        .await
        .expect_err("原生确认拒绝后必须中止");

        assert!(
            err.starts_with("MCP_DENY:"),
            "原生拒绝要带 DENY 前缀：{err}"
        );
        assert!(err.contains("点了否"), "理由应当原样透出：{err}");
        assert!(
            !counter.exists(),
            "拒绝必须发生在起进程之前，counter 不该出现"
        );
    })
}

/// F-17 B：原生确认放行 —— 回调在 `session_for` / `tools/call` 之前；连调两次 = 两次确认，
/// 且第二次复用同一进程。第一次确认时 counter 还不存在，直接钉住「先确认、后起进程」。
#[test]
fn 原生确认放行后才执行工具() {
    block_on(async {
        let counter = counter_path("confirm-allow");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        state.tool_allow.remember(&c, ["ping".to_string()], false);

        let confirmed_once = std::sync::atomic::AtomicUsize::new(0);
        let confirm = |_: &ServerCfg, _: &str, _: &Value| {
            if confirmed_once.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                assert!(!counter.exists(), "第一次确认时还不该起进程");
            }
            async { Ok::<(), String>(()) }
        };
        let first = call_impl_with(&d, &state, "s1", "ping", None, confirm)
            .await
            .expect("确认放行后应当真正执行");
        assert_eq!(first.text, "called ping", "结果应当来自假服务");

        let second = call_impl_with(
            &d,
            &state,
            "s1",
            "ping",
            None,
            |_: &ServerCfg, _: &str, _: &Value| {
                confirmed_once.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect("第二次确认放行后应当复用会话");
        assert_eq!(second.text, "called ping");
        assert_eq!(
            confirmed_once.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "每调用一次工具问一次原生确认"
        );

        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init / call");
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec!["init", "call ping", "call ping"],
            "两次调用应当复用同一进程（只 init 一次）"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// allowlist 拒绝时**不许弹原生确认**：确认必须在 allowlist 之后，不能为注定失败的调用
/// 打扰用户。用计数闭包证明它一次都没被调用。
#[test]
fn allowlist_拒绝时确认回调不被调用() {
    block_on(async {
        let c = cfg_with(&["--tools=ping"]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        // 故意不 remember：模拟「还没列过清单」。

        let calls = std::sync::atomic::AtomicUsize::new(0);
        let err = call_impl_with(
            &d,
            &state,
            "s1",
            "ping",
            None,
            |_: &ServerCfg, _: &str, _: &Value| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect_err("没列过清单必须拒绝");
        assert!(err.starts_with("MCP_POLICY:"), "策略拒绝要带前缀：{err}");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "allowlist 拒绝时不许弹原生确认"
        );
    })
}

/// 应用内配置确认都没过时，同样不许弹原生确认（gate 在 allowlist / 确认之前）。
#[test]
fn gate_未确认时确认回调不被调用() {
    block_on(async {
        let c = cfg_with(&["--tools=ping"]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.tool_allow.remember(&c, ["ping".to_string()], false);

        let calls = std::sync::atomic::AtomicUsize::new(0);
        call_impl_with(
            &d,
            &state,
            "s1",
            "ping",
            None,
            |_: &ServerCfg, _: &str, _: &Value| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect_err("没确认过配置必须拒绝");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "gate 拒绝时不许弹原生确认"
        );
    })
}

/// F-29：列工具的原生确认拒绝 —— 必须发生在 `session_for` 之前（counter 不出现），
/// 错误带 `MCP_DENY:`，且不留下授权。
#[test]
fn 列表原生确认拒绝时不起进程也不列清单() {
    block_on(async {
        let counter = counter_path("list-confirm-deny");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");

        let calls = std::sync::atomic::AtomicUsize::new(0);
        let err = list_impl_with(&d, &state, "s1", |cfg: &ServerCfg| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(cfg.id, "s1", "确认回调应当收到被列清单的服务配置");
            async { Err::<(), String>("测试：用户在原生确认里点了否".to_string()) }
        })
        .await
        .expect_err("原生确认拒绝后必须中止");

        assert!(
            err.starts_with("MCP_DENY:"),
            "原生拒绝要带 DENY 前缀：{err}"
        );
        assert!(err.contains("点了否"), "理由应当原样透出：{err}");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "应当恰好问一次原生确认"
        );
        assert!(
            !counter.exists(),
            "拒绝必须发生在起进程之前，counter 不该出现"
        );
        assert!(!state.list_native.granted(&c), "拒绝不能留下原生授权");
    })
}

/// F-29：列工具原生确认放行 → 同配置第二次列清单不再弹框（授权按指纹记），且复用同一进程。
#[test]
fn 列表原生确认放行后同配置只弹一次() {
    block_on(async {
        let counter = counter_path("list-confirm-allow");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");

        let calls = std::sync::atomic::AtomicUsize::new(0);
        let first = list_impl_with(&d, &state, "s1", |cfg: &ServerCfg| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(cfg.id, "s1");
            assert!(!counter.exists(), "第一次确认时还不该起进程");
            async { Ok::<(), String>(()) }
        })
        .await
        .expect("确认放行后应当列清单成功");
        assert_eq!(
            first
                .tools
                .iter()
                .map(|t| t.name.as_str())
                .collect::<Vec<_>>(),
            vec!["ping"],
            "清单应当来自假服务"
        );

        list_impl_with(&d, &state, "s1", |_: &ServerCfg| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok::<(), String>(()) }
        })
        .await
        .expect("第二次同配置列清单应当成功");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "同一份配置只问一次原生确认"
        );
        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init");
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec!["init"],
            "两次列清单应当复用同一进程"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// F-29：配置变更后旧原生授权失效 —— 重新列清单必须再弹一次，并起新进程。
#[test]
fn 列表原生确认配置变更后重新弹() {
    block_on(async {
        let counter = counter_path("list-confirm-cfg");
        let a = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let state = McpState::default();
        state.confirmed.record(&a).expect("确认应当成功");
        list_impl_with(&doc(vec![a.clone()]), &state, "s1", |_| async {
            Ok::<(), String>(())
        })
        .await
        .expect("第一次列清单应当成功");

        let mut b = a.clone();
        b.args.push("--changed".to_string());
        assert!(!state.list_native.granted(&b), "配置变了旧原生授权必须失效");
        state.confirmed.record(&b).expect("重新确认应当成功");

        let calls = std::sync::atomic::AtomicUsize::new(0);
        list_impl_with(&doc(vec![b.clone()]), &state, "s1", |cfg: &ServerCfg| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(cfg.args, b.args, "确认回调应当收到新配置");
            async { Ok::<(), String>(()) }
        })
        .await
        .expect("配置变更后重新原生确认应当能列清单");
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "配置变更后必须重新弹一次"
        );
        let lines = std::fs::read_to_string(&counter).expect("假服务应当写下 init");
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec!["init", "init"],
            "换配置应当起新进程"
        );
        let _ = std::fs::remove_file(&counter);
    })
}

/// F-29：原生确认单飞闸门是列工具与调工具**共用**的 —— 已有确认未决时列清单直接拒绝，
/// 不堆第二个模态框、不起进程、不记授权。
#[test]
fn 列表原生确认并发时只留一个() {
    block_on(async {
        let counter = counter_path("list-confirm-busy");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");

        let held = state
            .confirm_gate
            .try_lock()
            .expect("测试应当能占住确认闸门");
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let err = list_impl_with(&d, &state, "s1", |_: &ServerCfg| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok::<(), String>(()) }
        })
        .await
        .expect_err("已有确认未决时必须拒绝并发列清单");
        drop(held);

        assert!(
            err.starts_with("MCP_DENY:"),
            "并发占位要带 DENY 前缀：{err}"
        );
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "占位拒绝不应该再弹一次确认"
        );
        assert!(!counter.exists(), "占位拒绝不该起进程");
        assert!(!state.list_native.granted(&c), "占位拒绝不能留下授权");
    })
}

/// 原生确认单飞：已有确认未决时，后续调用直接拒绝，不堆第二个模态框、也不起进程。
#[test]
fn 原生确认并发时只留一个() {
    block_on(async {
        let counter = counter_path("confirm-busy");
        let c = cfg_with(&[
            "--tools=ping",
            &format!("--counter={}", counter.to_string_lossy()),
        ]);
        let d = doc(vec![c.clone()]);
        let state = McpState::default();
        state.confirmed.record(&c).expect("确认应当成功");
        state.tool_allow.remember(&c, ["ping".to_string()], false);

        let held = state
            .confirm_gate
            .try_lock()
            .expect("测试应当能占住确认闸门");
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let err = call_impl_with(
            &d,
            &state,
            "s1",
            "ping",
            None,
            |_: &ServerCfg, _: &str, _: &Value| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { Ok::<(), String>(()) }
            },
        )
        .await
        .expect_err("已有确认未决时必须拒绝并发调用");
        drop(held);

        assert!(
            err.starts_with("MCP_DENY:"),
            "并发占位要带 DENY 前缀：{err}"
        );
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "占位拒绝不应该再弹一次确认"
        );
        assert!(!counter.exists(), "占位拒绝不该起进程");
    })
}

/// F-30：MCP 子进程只继承白名单系统环境变量 —— 父进程里的密钥类 / 可注入代码变量
/// 看不到，但 PATH、HOME / USERPROFILE 等启动必需变量还在（真 node 子进程 + 协议回显）。
#[test]
fn 子进程不继承父进程密钥类环境变量() {
    block_on(async {
        let secret = "modulo-test-secret-9f3a";
        std::env::set_var("MODULO_TEST_SECRET", secret);
        // NODE_OPTIONS 是可注入代码的环境变量（也不在白名单里）；用无害值，万一被测窗口内
        // 有别的测试起 node 也不会被影响。
        std::env::set_var("NODE_OPTIONS", "--no-warnings");
        let c = cfg_with(&["--env-echo"]);
        let spawned = Session::spawn_with_timeout(&c, Duration::from_secs(5));
        std::env::remove_var("MODULO_TEST_SECRET");
        std::env::remove_var("NODE_OPTIONS");
        let mut s = spawned.expect("会话应当起得来");
        s.ensure_ready().await.expect("initialize 应当成功");

        let v = s
            .request(
                "tools/call",
                Some(pure::call_params("env_probe", Some(json!({})))),
            )
            .await
            .expect("tools/call 应当成功");
        let r = parse_call_tool_result(&v).expect("结果形状应当合法");
        let text = r
            .content
            .iter()
            .filter_map(|c| c.text.as_deref())
            .collect::<Vec<_>>()
            .join("");
        let dump: Value = serde_json::from_str(&text).expect("假服务应当回 JSON 环境快照");
        assert!(
            dump["secret"].is_null(),
            "MODULO_TEST_SECRET 不该传给 MCP 子进程：{text}"
        );
        assert!(
            !text.contains(secret),
            "密钥值不能出现在子进程环境里：{text}"
        );
        assert!(
            dump["nodeOptions"].is_null(),
            "NODE_OPTIONS 不该传给 MCP 子进程：{text}"
        );
        assert!(
            dump["path"].is_string() && !dump["path"].as_str().unwrap_or("").is_empty(),
            "PATH 等启动必需变量应保留：{text}"
        );
        assert!(
            dump["home"].is_string() && !dump["home"].as_str().unwrap_or("").is_empty(),
            "HOME / USERPROFILE 应保留：{text}"
        );
    })
}

/// F-40：配置级显式 env 在系统白名单之后应用（真 node 子进程 + 协议回显）。
#[test]
fn 显式环境变量传给子进程() {
    block_on(async {
        let mut c = cfg_with(&["--env-echo"]);
        c.env
            .insert("MODULO_EXPLICIT".to_string(), "from-config".to_string());
        let mut s = Session::spawn_with_timeout(&c, Duration::from_secs(5))
            .expect("显式 env 的会话应当起得来");
        s.ensure_ready().await.expect("initialize 应当成功");
        let v = s
            .request(
                "tools/call",
                Some(pure::call_params("env_probe", Some(json!({})))),
            )
            .await
            .expect("tools/call 应当成功");
        let r = parse_call_tool_result(&v).expect("结果形状应当合法");
        let text = r
            .content
            .iter()
            .filter_map(|c| c.text.as_deref())
            .collect::<Vec<_>>()
            .join("");
        let dump: Value = serde_json::from_str(&text).expect("假服务应当回 JSON 环境快照");
        assert_eq!(
            dump["explicit"], "from-config",
            "显式 env 应当传给子进程：{text}"
        );
        assert!(dump["secret"].is_null(), "父进程密钥仍不该出现：{text}");
    })
}

/// F-35：会话 Drop 后，作业对象必须把孙进程一起收掉（旧实现只 kill 直接子进程，
/// wrapper 派生的孙进程会留在后台继续写心跳）。
#[cfg(windows)]
#[test]
fn 会话结束时作业对象收掉孙进程() {
    block_on(async {
        let beat = counter_path("grandchild-drop");
        let c = cfg_wrapper(&beat, "ok");
        let mut s = Session::spawn(&c).expect("进程应当能起来");
        s.ensure_ready().await.expect("带孙进程的服务仍应握手成功");
        let len1 = wait_beat_nonzero(&beat);
        assert!(len1 > 0, "假服务的孙进程应当开始写心跳：{}", beat.display());
        std::thread::sleep(Duration::from_millis(250));
        let len2 = beat_len(&beat);
        assert!(
            len2 > len1,
            "会话存续期间孙进程心跳应当增长：{len1} -> {len2}"
        );
        drop(s);
        std::thread::sleep(Duration::from_millis(250));
        let stop1 = beat_len(&beat);
        std::thread::sleep(Duration::from_millis(300));
        let stop2 = beat_len(&beat);
        assert_eq!(
            stop1, stop2,
            "会话结束后孙进程还在写心跳（作业对象没杀掉整棵进程树）"
        );
        let _ = std::fs::remove_file(&beat);
    })
}

/// F-35：超时终止路径也要把整棵进程树收掉，而不是只杀直接子进程。
#[cfg(windows)]
#[test]
fn 超时终止也会收掉孙进程() {
    block_on(async {
        let beat = counter_path("grandchild-timeout");
        let c = cfg_wrapper(&beat, "hang");
        let mut s =
            Session::spawn_with_timeout(&c, Duration::from_millis(2000)).expect("进程应当能起来");
        let err = s.ensure_ready().await.expect_err("不回话的服务应当超时");
        assert!(err.contains("没回话"), "错误里应当说明超时：{err}");
        assert!(s.is_failed(), "超时之后会话必须判死");
        let len = wait_beat_nonzero(&beat);
        assert!(len > 0, "超时前孙进程应当已开始写心跳");
        std::thread::sleep(Duration::from_millis(250));
        let stop1 = beat_len(&beat);
        std::thread::sleep(Duration::from_millis(300));
        let stop2 = beat_len(&beat);
        assert_eq!(stop1, stop2, "超时终止后孙进程还在写心跳");
        let _ = std::fs::remove_file(&beat);
    })
}

#[cfg(windows)]
fn cfg_wrapper(beat: &std::path::Path, mode: &str) -> ServerCfg {
    const WRAPPER: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/fake-mcp-wrapper.cmd"
    );
    ServerCfg {
        id: "s1".to_string(),
        name: "假服务".to_string(),
        command: "cmd".to_string(),
        args: vec![
            "/C".to_string(),
            WRAPPER.to_string(),
            beat.to_string_lossy().into_owned(),
            mode.to_string(),
        ],
        enabled: true,
        env: Default::default(),
    }
}

fn beat_len(p: &std::path::Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn wait_beat_nonzero(p: &std::path::Path) -> u64 {
    for _ in 0..40 {
        let n = beat_len(p);
        if n > 0 {
            return n;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    0
}
