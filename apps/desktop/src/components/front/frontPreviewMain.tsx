import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import { FrontPreviewPage } from "./FrontPreviewPage";

const syncPageHidden = () => {
  document.documentElement.dataset.pageHidden = document.hidden ? "true" : "false";
};
syncPageHidden();
document.addEventListener("visibilitychange", syncPageHidden);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <FrontPreviewPage />
  </React.StrictMode>,
);
