import { useEffect, useMemo, useState } from "react";
import type { Agent, McpServer, Permission, Script, TaskCreate } from "../../api";
import { PERMISSION_LABEL, agentColor } from "../../util";

interface Props {
  agents: Agent[];
  scripts: Script[];
  mcp: McpServer[];
  onDispatch: (body: TaskCreate) => Promise<void>;
  onRunScript: (name: string) => Promise<void>;
}

const RECENT_DIRS_KEY = "cc_recent_dirs";

export default function Dispatch({ agents, scripts, mcp, onDispatch, onRunScript }: Props) {
  const [agent, setAgent] = useState("");
  const [prompt, setPrompt] = useState("");
  const [permission, setPermission] = useState<Permission>("read_only");
  const [workdir, setWorkdir] = useState("");
  const [mcpSel, setMcpSel] = useState<string[]>([]);
  const [orchestrate, setOrchestrate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recentDirs, setRecentDirs] = useState<string[]>(
    () => JSON.parse(localStorage.getItem(RECENT_DIRS_KEY) ?? "[]"),
  );

  // 預設選第一個可用的 agent
  useEffect(() => {
    if (!agent && agents.length) setAgent((agents.find((a) => a.health.ok) ?? agents[0]).name);
  }, [agents, agent]);

  const current = useMemo(() => agents.find((a) => a.name === agent), [agents, agent]);

  const submit = async () => {
    if (!agent || !prompt.trim() || busy) return;
    setBusy(true);
    try {
      await onDispatch({
        agent,
        prompt: prompt.trim(),
        permission,
        workdir: workdir.trim() || null,
        mcp_servers: current?.supports_mcp ? mcpSel : [],
        orchestrate: !!current?.supports_orchestrate && orchestrate,
      });
      setPrompt("");
      if (workdir.trim()) {
        const next = [workdir.trim(), ...recentDirs.filter((d) => d !== workdir.trim())].slice(0, 8);
        setRecentDirs(next);
        localStorage.setItem(RECENT_DIRS_KEY, JSON.stringify(next));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="panel dispatch">
      <h2 className="panel-title">派工</h2>

      <label className="field-label">交給誰</label>
      <div className="agent-grid">
        {agents.map((a) => (
          <button
            key={a.name}
            className={`agent-pick ${agent === a.name ? "on" : ""} ${a.health.ok ? "" : "down"}`}
            style={{ "--c": agentColor(a.name) } as React.CSSProperties}
            onClick={() => setAgent(a.name)}
            title={a.health.ok ? `${a.health.version ?? ""}` : a.health.detail}
          >
            <span className="dot" />
            {a.label}
          </button>
        ))}
      </div>
      {current && !current.health.ok && (
        <p className="warn">⚠ {current.label} 目前無法使用：{current.health.detail}</p>
      )}

      {current?.supports_orchestrate && (
        <label className={`orch-toggle ${orchestrate ? "on" : ""}`}>
          <input type="checkbox" checked={orchestrate} onChange={(e) => setOrchestrate(e.target.checked)} />
          <span className="orch-switch" />
          <span>
            <strong>總管模式</strong>
            <span className="hint">讓 {current.label} 拆解目標，自動把子任務派給其他 agent 再彙整</span>
          </span>
        </label>
      )}

      <label className="field-label" htmlFor="prompt">{orchestrate && current?.supports_orchestrate ? "大目標" : "要做什麼"}</label>
      <textarea
        id="prompt"
        className="prompt"
        placeholder="描述任務，例如：幫我檢查 src/ 裡有沒有沒用到的函式，列成清單"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
        }}
        rows={7}
      />

      <label className="field-label">權限</label>
      <div className="segmented">
        {(Object.keys(PERMISSION_LABEL) as Permission[]).map((p) => (
          <button
            key={p}
            className={`${permission === p ? "on" : ""} ${p === "full" ? "danger" : ""}`}
            onClick={() => setPermission(p)}
            title={PERMISSION_LABEL[p].hint}
          >
            {PERMISSION_LABEL[p].label}
          </button>
        ))}
      </div>
      <p className="hint">{PERMISSION_LABEL[permission].hint}</p>

      <label className="field-label" htmlFor="workdir">工作資料夾（選填）</label>
      <input
        id="workdir"
        className="input mono"
        placeholder="留空 = 為這個任務開一個新資料夾"
        value={workdir}
        onChange={(e) => setWorkdir(e.target.value)}
        list="recent-dirs"
      />
      <datalist id="recent-dirs">
        {recentDirs.map((d) => <option key={d} value={d} />)}
      </datalist>

      {mcp.length > 0 && (
        <>
          <label className="field-label">MCP 工具</label>
          {current?.supports_mcp ? (
            <div className="chips">
              {mcp.map((m) => (
                <label key={m.name} className={`chip ${mcpSel.includes(m.name) ? "on" : ""}`}>
                  <input
                    type="checkbox"
                    checked={mcpSel.includes(m.name)}
                    onChange={(e) =>
                      setMcpSel(e.target.checked ? [...mcpSel, m.name] : mcpSel.filter((x) => x !== m.name))
                    }
                  />
                  {m.name}
                </label>
              ))}
            </div>
          ) : (
            <p className="hint">{current?.label ?? "這個 agent"} 目前還不支援從這裡帶入 MCP 工具</p>
          )}
        </>
      )}

      <button className="primary" disabled={!agent || !prompt.trim() || busy} onClick={submit}>
        {busy ? "派工中…" : "派工"} <kbd>Ctrl</kbd>+<kbd>Enter</kbd>
      </button>

      {scripts.length > 0 && (
        <>
          <h2 className="panel-title sub">自動化腳本</h2>
          <ul className="script-list">
            {scripts.map((s) => (
              <li key={s.name}>
                <div>
                  <div className="script-name">{s.name}</div>
                  <div className="hint">{s.description || s.command.join(" ")}</div>
                </div>
                <button className="ghost" onClick={() => onRunScript(s.name)}>執行</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
