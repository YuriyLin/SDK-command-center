// 線條圖示（與設計稿一致的 stroke 風格）
type P = { size?: number };
const base = (size = 16) => ({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "aria-hidden": true as const });

export const PlusIcon = ({ size }: P) => <svg {...base(size ?? 14)} strokeWidth={2}><path d="M12 5v14M5 12h14" /></svg>;
export const CheckIcon = ({ size }: P) => <svg {...base(size ?? 16)} strokeWidth={3}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
export const TeamIcon = ({ size }: P) => (
  <svg {...base(size)} strokeWidth={1.8}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17.5" cy="9" r="2.5" /><path d="M17 14.5c2.3.2 4 1.8 4.5 4.5" /></svg>
);
export const TasksIcon = ({ size }: P) => (
  <svg {...base(size)} strokeWidth={1.8}><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6l1 1 2-2M4 12l1 1 2-2" /><circle cx="5" cy="18" r="1.2" /></svg>
);
export const BoltIcon = ({ size }: P) => <svg {...base(size)} strokeWidth={1.8}><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>;
export const StopIcon = ({ size }: P) => <svg {...base(size ?? 14)} strokeWidth={2}><rect x="6" y="6" width="12" height="12" rx="2" /></svg>;
export const SendIcon = ({ size }: P) => <svg {...base(size ?? 15)} strokeWidth={2}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const BackIcon = ({ size }: P) => <svg {...base(size ?? 14)} strokeWidth={2}><path d="M15 6l-6 6 6 6" /></svg>;
export const ChevronIcon = ({ size, open }: P & { open?: boolean }) => (
  <svg {...base(size ?? 12)} strokeWidth={2} style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform .15s" }}><path d="M9 6l6 6-6 6" /></svg>
);
export const ToolIcon = ({ size }: P) => <svg {...base(size ?? 13)} strokeWidth={1.8}><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z" /></svg>;
