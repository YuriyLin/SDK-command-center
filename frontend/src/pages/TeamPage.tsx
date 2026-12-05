import { useEffect, useMemo, useState } from "react";
import type { Shared } from "../App";
import type { Role, Team } from "../cc";
import { cc, harnessColor, harnessLabel } from "../cc";
import { BackIcon, PlusIcon } from "../components/Icons";

const HARNESSES = ["claude-code", "codex", "hermes", "agy", "opencode"];
const APPROVALS: [string, string, string][] = [
  ["default", "每步核准", "改檔或執行指令前會先問"],
  ["accept-edits", "可改檔", "可直接改檔，其他動作會先問"],
  ["auto", "自動", "由 agent 自行判斷是否需要詢問"],
  ["bypass-permissions", "完全放行", "不詢問任何事，請只在信任的專案使用"],
];

type Sel = { kind: "orchestrator" } | { kind: "role"; index: number } | { kind: "new" };

const initial = (name: string) => [...name][0] ?? "?";

export default function TeamPage({ s }: { s: Shared }) {
  const [team, setTeam] = useState<Team | null>(s.team);
  const [sel, setSel] = useState<Sel>({ kind: "orchestrator" });
  const [draft, setDraft] = useState<Role | Team["orchestrator"] | null>(null);
  const [saving, setSaving] = useState(false);
  const [showRules, setShowRules] = useState(false);

  useEffect(() => { cc.team().then(setTeam).catch(() => {}); }, []);
  useEffect(() => {
    if (!team) return;
    if (sel.kind === "orchestrator") setDraft({ ...team.orchestrator });
    else if (sel.kind === "role") setDraft({ ...team.roles[sel.index] });
    else setDraft({ id: "", name: "", harness: "codex", duties: "", can_spawn_subagents: false, max_parallel: 1, enabled: true, model: null });
  }, [sel, team]);

  const dirty = useMemo(() => {
    if (!team || !draft) return false;
    if (sel.kind === "orchestrator") return JSON.stringify(draft) !== JSON.stringify(team.orchestrator);
    if (sel.kind === "role") return JSON.stringify(draft) !== JSON.stringify(team.roles[sel.index]);
    return true;
  }, [draft, sel, team]);

  if (!team || !draft) return <div className="cc-boot">載入中…</div>;

  const save = async (next: Team) => {
    setSaving(true);
    const out = await s.guard(cc.saveTeam(next));
    setSaving(false);
    if (!out) return false;
    setTeam(out); s.setTeam(out);
    if (s.project) await s.guard(cc.applyTeam(s.project.id));
    s.toast(s.project ? "已儲存，並套用到這個專案的總管（下一次啟動總管時生效）" : "已儲存");
    return true;
  };
  const onSave = async () => {
    if (sel.kind === "orchestrator") await save({ ...team, orchestrator: draft as Team["orchestrator"] });
    else if (sel.kind === "role") {
      const roles = team.roles.slice(); roles[sel.index] = draft as Role;
      await save({ ...team, roles });
    } else {
      const r = draft as Role;
      const id = r.id || slug(r.name, team.roles.length);
      if (await save({ ...team, roles: [...team.roles, { ...r, id }] })) setSel({ kind: "role", index: team.roles.length });
    }
  };
  const onDelete = async () => {
    if (sel.kind !== "role" || !window.confirm(`確定刪除「${team.roles[sel.index].name}」？`)) return;
    if (await save({ ...team, roles: team.roles.filter((_, i) => i !== sel.index) })) setSel({ kind: "orchestrator" });
  };

  const isOrch = sel.kind === "orchestrator";
  const set = (patch: Partial<Role & Team["orchestrator"]>) => setDraft((d) => ({ ...d!, ...patch }) as typeof d);
  const role = draft as Role;
  const orch = draft as Team["orchestrator"];

  return (
    <div className="cc-layout">
      <main className="cc-main cc-team">
        <a href="#/chat" className="cc-back"><BackIcon />回到對話</a>
        <div className="cc-row gap16 wrap end">
          <div className="cc-grow">
            <h1 className="cc-title">團隊</h1>
            <p className="cc-muted">總管會依職責把工作交給這些成員。每個成員綁定一個 agent，可以設定能不能再開平行子 agent、同時執行幾個。</p>
          </div>
          <button className="cc-btn light" onClick={() => setSel({ kind: "new" })}><PlusIcon />新增成員</button>
        </div>
        <div className="cc-rolegrid">
          <RoleCard on={isOrch} name={team.orchestrator.name} harness={team.orchestrator.harness} model={team.orchestrator.model}
            duties={team.orchestrator.duties} tags={["協調者", APPROVALS.find((a) => a[0] === team.orchestrator.approval)?.[1] ?? ""]}
            lead onClick={() => setSel({ kind: "orchestrator" })} />
          {team.roles.map((r, i) => (
            <RoleCard key={r.id} on={sel.kind === "role" && sel.index === i} name={r.name} harness={r.harness} model={r.model}
              duties={r.duties} disabled={!r.enabled}
              tags={[r.can_spawn_subagents ? "可開子 agent" : "", `同時最多 ${r.max_parallel}`, r.enabled ? "" : "停用中"]}
              onClick={() => setSel({ kind: "role", index: i })} />
          ))}
          <div className="cc-rolecard ghostcard">
            <span className="cc-avatar sq" style={{ color: harnessColor("dot") }}>D</span>
            <div><div className="strong">生活助理（Dot）</div><div className="cc-muted small">ChatGPT Dot · 透過 Slack，之後接上</div></div>
          </div>
        </div>
        <section>
          <button className="cc-link" onClick={() => setShowRules((v) => !v)}>{showRules ? "收起" : "查看"}總管實際收到的規則</button>
          {showRules && <pre className="cc-code mt6">{team.rules_preview}</pre>}
        </section>
      </main>

      <aside className="cc-editor" aria-label="編輯成員">
        <h2 className="cc-h2b">{sel.kind === "new" ? "新增成員" : `編輯：${(draft as { name: string }).name || "未命名"}`}</h2>
        <label className="cc-field">名稱<input className="cc-input" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <div className="cc-grid2">
          <label className="cc-field">Agent
            <select className="cc-input" value={draft.harness} onChange={(e) => set({ harness: e.target.value })}>
              {HARNESSES.map((h) => <option key={h} value={h}>{harnessLabel(h)}</option>)}
            </select>
          </label>
          <label className="cc-field">模型（選填）
            <input className="cc-input" value={draft.model ?? ""} placeholder="預設" onChange={(e) => set({ model: e.target.value || null })} />
          </label>
        </div>
        <label className="cc-field">職責與工作方式
          <textarea className="cc-input" rows={6} value={draft.duties} onChange={(e) => set({ duties: e.target.value })} />
        </label>
        {isOrch ? (
          <fieldset className="cc-field">
            <legend>權限</legend>
            <div className="cc-seg">
              {APPROVALS.map(([v, label, hint]) => (
                <button key={v} className={orch.approval === v ? "on" : ""} title={hint} onClick={() => set({ approval: v })}>{label}</button>
              ))}
            </div>
            <span className="cc-muted small">{APPROVALS.find((a) => a[0] === orch.approval)?.[2]}</span>
          </fieldset>
        ) : (
          <div className="cc-optbox">
            <label className="cc-check-row"><input type="checkbox" checked={role.enabled} onChange={(e) => set({ enabled: e.target.checked })} />啟用（總管可以派工給這個成員）</label>
            <label className="cc-check-row"><input type="checkbox" checked={role.can_spawn_subagents} onChange={(e) => set({ can_spawn_subagents: e.target.checked })} />可以在自己的 CLI 裡再開平行子 agent</label>
            <label className="cc-check-row">同時執行上限
              <input className="cc-input num" type="number" min={1} max={10} value={role.max_parallel}
                onChange={(e) => set({ max_parallel: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} />
            </label>
          </div>
        )}
        <div className="cc-row gap8 mt-auto">
          <button className="cc-btn primary grow" onClick={onSave} disabled={saving || !dirty || !draft.name.trim() || !draft.duties.trim()}>
            {saving ? "儲存中…" : "儲存"}
          </button>
          {sel.kind === "role" && <button className="cc-btn danger" onClick={onDelete}>刪除</button>}
          <button className="cc-btn ghost" onClick={() => setSel(sel.kind === "new" ? { kind: "orchestrator" } : { ...sel })} disabled={!dirty}>取消</button>
        </div>
      </aside>
    </div>
  );
}

function RoleCard({ on, name, harness, model, duties, tags, lead, disabled, onClick }: {
  on: boolean; name: string; harness: string; model?: string | null; duties: string; tags: string[];
  lead?: boolean; disabled?: boolean; onClick: () => void;
}) {
  const color = harnessColor(harness);
  return (
    <button className={`cc-rolecard ${on ? "on" : ""} ${disabled ? "off" : ""}`} onClick={onClick}>
      <span className="cc-row gap10">
        <span className="cc-avatar sq" style={{ color, background: `${color}1f` }}>{initial(name)}</span>
        <span><span className="strong block">{name}</span><span className="cc-muted small block">{harnessLabel(harness)}{model ? ` · ${model}` : ""}</span></span>
        {lead && <span className="cc-badge amber boxed" style={{ marginLeft: "auto" }}>協調者</span>}
      </span>
      <span className="cc-muted small cc-clamp3">{duties}</span>
      <span className="cc-row gap6 wrap">{tags.filter(Boolean).slice(lead ? 1 : 0).map((t) => <span key={t} className="cc-tag">{t}</span>)}</span>
    </button>
  );
}

function slug(name: string, n: number) {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return ascii || `role-${n + 1}`;
}
