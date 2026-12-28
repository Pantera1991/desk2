import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import type { MessageKey } from "@/i18n";
import { agentName } from "@/lib/projectView";
import { skillsDataApi, type DesignSkill } from "@/lib/skillsDataApi";
import { useT } from "@/state/prefs";
import { Fold } from "./BrowserComputerSection";

const KEY = ["design-skills"];

/** Options → Agents: the design skills that come with Desk, the whole set and one by one. */
export function DesignSkillsSection() {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: KEY, queryFn: skillsDataApi.design, retry: false, refetchOnMount: "always" });
  const change = useMutation({
    mutationFn: ({ skill, enabled }: { skill: string | null; enabled: boolean }) => skillsDataApi.setDesign(skill, enabled),
    onSuccess: (now) => qc.setQueryData(KEY, now),
    onError: (e) => {
      toast(String(e));
      // The choice may be saved although one folder could not be changed.
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["skills-hub"] }),
  });
  if (!data) return error ? <span role="alert" className="opt-hint t-rose">{String(error)}</span> : null;

  const note = (skill: DesignSkill) => {
    if (skill.taken.length > 0) return t("dsk.taken", { agents: skill.taken.map(agentName).join(", ") });
    return data.active && data.enabled && skill.enabled && skill.agents.length === 0 ? t("dsk.nobody") : "";
  };
  return (
    <section className="stack" aria-label={t("dsk.title")}>
      <div className="surface list opt-list">
        <div className="between">
          <div>
            <h2 className="section">{t("dsk.title")}</h2>
            <span className="opt-hint">{t("dsk.hint", { author: data.author })}</span>
            <span className="opt-hint">{t(data.active ? "dsk.next" : "dsk.inactive")}</span>
          </div>
          <Switch label={t("dsk.title")} checked={data.enabled} disabled={change.isPending} onChange={(enabled) => change.mutate({ skill: null, enabled })} />
        </div>
        <Fold title={t("dsk.list")} sum={t("dsk.count", { n: data.enabled ? data.skills.filter((s) => s.enabled).length : 0, all: data.skills.length })}>
          {data.skills.map((skill) => (
            <div className="between" key={skill.name}>
              <div>
                <span className="mono">{skill.name}</span>
                <span className="opt-hint">{t(`dsk.s.${skill.name}` as MessageKey)}</span>
                {note(skill) && <span className="opt-hint"><span className="t-amber">{note(skill)}</span></span>}
              </div>
              <Switch label={skill.name} checked={skill.enabled} disabled={!data.enabled || change.isPending} onChange={(enabled) => change.mutate({ skill: skill.name, enabled })} />
            </div>
          ))}
          <span className="opt-hint">{t("dsk.origin", { source: data.source.replace("https://", ""), commit: data.commit.slice(0, 7) })}</span>
        </Fold>
      </div>
    </section>
  );
}
