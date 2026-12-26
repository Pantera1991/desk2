import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles/desk-proto.css";
import "./styles/live-board.css";
import { LiveBoardPreview } from "./components/live-board/LiveBoardPreview";

createRoot(document.getElementById("root")!).render(<LiveBoardPreview />);
