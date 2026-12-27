import { useTr } from "@/dc/useTr";

/** Why nothing more can be written here: the folder of the conversation was removed. The person decides where it goes on. */
export function GoneFolderBar({ project, onContinue }: { project: { path: string; name: string } | null; onContinue: (path: string) => void }) {
  const tr = useTr();
  return (
    <div role="status" className="t-amber" style={{ flex: "none", display: "flex", alignItems: "center", gap: 12, padding: "8px 12px", fontSize: 12, borderBottom: "1px solid var(--hairline)" }}>
      <span style={{ flex: 1 }}>{goneText(tr, project?.name)}</span>
      {project && <button type="button" className="btn-ghost btn-sm" onClick={() => onContinue(project.path)}>{tr("Pisz dalej w folderze projektu")}</button>}
    </div>
  );
}

export const goneText = (tr: (text: string) => string, project?: string) =>
  project
    ? tr("Folderu tej rozmowy już nie ma. Możesz ją czytać, a pisać dalej w folderze projektu „{project}”.").replace("{project}", project)
    : tr("Folderu tej rozmowy już nie ma. Możesz ją czytać. Żeby pisać dalej, wybierz inny folder pod polem wiadomości.");
