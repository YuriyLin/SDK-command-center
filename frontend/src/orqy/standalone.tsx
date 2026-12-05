// 單獨的示範頁（不需要後端），用來打包成單一 HTML 分享
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import OrqyApp from "./OrqyApp";

createRoot(document.getElementById("root")!).render(<StrictMode><OrqyApp /></StrictMode>);
