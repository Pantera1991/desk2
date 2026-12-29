import { useEffect, useState } from "react";
import { useTr } from "@/dc/useTr";
import { fileThere } from "@/lib/fileThere";

/** Says at a request to write a file that what is in it now will be gone. Nothing for a new file. */
export function ReplacesFile({ path, cwd, away }: { path: string; cwd?: string; away: boolean }) {
  const tr = useTr();
  const [there, setThere] = useState<boolean | null>(away ? null : false);
  useEffect(() => {
    // The files of another computer cannot be seen from here.
    if (away) return setThere(null);
    let here = true;
    void fileThere(path, cwd).then((answer) => { if (here) setThere(answer); });
    return () => { here = false; };
  }, [path, cwd, away]);
  if (there === false) return null;
  return <span className="kw-replaces">{there ? tr("Zastąpi całą zawartość pliku") : tr("Jeśli plik istnieje, zastąpi całą jego zawartość")}</span>;
}
