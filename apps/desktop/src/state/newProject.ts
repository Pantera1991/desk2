import { useCallback, useState } from "react";

/** The dialog "New project" and the name it opens with. The name from ⌘P is for that one opening only. */
export function useNewProject() {
  const [newProjectOpen, setOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const setNewProjectOpen = useCallback((open: boolean) => {
    setOpen(open);
    if (!open) setNewProjectName("");
  }, []);
  return { newProjectOpen, setNewProjectOpen, newProjectName, setNewProjectName };
}
