import { handle, on } from "./channels";
import type { AgentId } from "../../shared/types/agents";
import type { EditorReport, NoticeReport } from "../../shared/types/app";
import type { ActionResult } from "../../shared/types/action";
import type { ProjectRef } from "../../shared/types/project";
import type { HandoverResult, LinkRef, LinkResult, TabDescriptor } from "../../shared/types/terminals";
import { effectivePrompt } from "../../shared/prompts";
import { notOpenMessage } from "../store/runtime-ref";
import { sessionTitle } from "../tracked";
import type { IpcDeps } from "./deps";

/** The terminals, plus what only the renderer knows about its editor tabs and shown notices. */
export function registerTerminalsIpc({
  store,
  settings,
  repositories,
  tabManagers,
  records,
}: Pick<IpcDeps, "store" | "settings" | "repositories" | "tabManagers" | "records">): void {
  handle("tabs:list", (_event, ref: ProjectRef): TabDescriptor[] => {
    return tabManagers.get(ref)?.snapshot() ?? [];
  });

  handle("tabs:create", (_event, ref: ProjectRef, agentId: AgentId): TabDescriptor => {
    const manager = tabManagers.get(ref);
    if (!manager) {
      throw new Error(notOpenMessage(store, ref));
    }
    return manager.createTab(agentId);
  });

  // Once the window's own tabs are back: see `TabSessionManager.restore`.
  on("tabs:restore", (_event, ref: ProjectRef, shellIds: string[]) => {
    tabManagers.get(ref)?.restore(shellIds);
  });

  // The tab menu's Close: the same as `tet-ctl tabs-close`, no archive.
  handle("tabs:close", async (_event, ref: ProjectRef, tabIds: string[]): Promise<void> => {
    await tabManagers.get(ref)?.closeTabs(tabIds);
  });

  // The tab menu's Archive: keeps the tab's session; the window's close does the same.
  handle("tabs:archive", async (_event, ref: ProjectRef, tabIds: string[]): Promise<void> => {
    await tabManagers.get(ref)?.closeKeepingSessions(tabIds);
  });

  handle(
    "tabs:rename",
    async (_event, ref: ProjectRef, tabId: string, title: string): Promise<ActionResult> =>
      (await tabManagers.get(ref)?.renameTab(tabId, title)) ?? { ok: true },
  );

  // A tab dropped on an issue's or change request's row.
  handle(
    "tabs:link",
    (_event, ref: ProjectRef, tabId: string, link: LinkRef): LinkResult =>
      tabManagers.get(ref)?.link(tabId, link) ?? { ok: false, error: notOpenMessage(store, ref) },
  );

  // A session's row in its issue's, change request's or contact's tab.
  handle(
    "tabs:unlink",
    (_event, ref: ProjectRef, tabId: string, link: LinkRef): ActionResult =>
      tabManagers.get(ref)?.unlink(tabId, link) ?? { ok: false, error: notOpenMessage(store, ref) },
  );

  handle(
    "tabs:hand-over",
    async (_event, ref: ProjectRef, tabId: string, agentId: AgentId): Promise<HandoverResult> =>
      (await tabManagers.get(ref)?.handOver(tabId, agentId)) ?? { ok: false, error: notOpenMessage(store, ref) },
  );

  // From Local Changes, and from the notice of a git command stopped on conflicts, which may be resolved
  // by the time it is used.
  handle("tabs:resolve-conflicts", (_event, ref: ProjectRef, agentId: AgentId): HandoverResult => {
    const manager = tabManagers.get(ref);
    const repository = repositories.get(ref);
    if (!manager || !repository) {
      return { ok: false, error: notOpenMessage(store, ref) };
    }
    if (!repository.hasConflicts()) {
      return { ok: false, error: "No conflicts are left to resolve" };
    }
    const prompt = effectivePrompt(settings.get().prompts.texts, "conflicts");
    // Detached, as a rebase leaves it, HEAD names no branch.
    const { head, detached } = repository.getState();
    const branch = detached ? "" : head;
    return { ok: true, tab: manager.createTab(agentId, false, prompt, sessionTitle("Resolve conflicts", branch)) };
  });

  handle("archive:list", (_event, ref: ProjectRef): TabDescriptor[] => {
    return tabManagers.get(ref)?.archivedSnapshot() ?? [];
  });

  handle(
    "archive:reopen",
    async (_event, ref: ProjectRef, tabId: string): Promise<ActionResult> =>
      (await tabManagers.get(ref)?.reopenArchived(tabId)) ?? { ok: true },
  );

  handle(
    "archive:rename",
    async (_event, ref: ProjectRef, tabId: string, title: string): Promise<ActionResult> =>
      (await tabManagers.get(ref)?.renameArchived(tabId, title)) ?? { ok: true },
  );

  handle(
    "archive:delete",
    async (_event, ref: ProjectRef, tabId: string): Promise<ActionResult> =>
      (await tabManagers.get(ref)?.deleteArchived(tabId)) ?? { ok: true },
  );

  handle(
    "archive:reorder",
    (_event, ref: ProjectRef, tabIds: string[]): ActionResult => tabManagers.get(ref)?.reorderArchived(tabIds) ?? { ok: true },
  );

  // A running tab quits first.
  handle("tabs:restart", (_event, ref: ProjectRef, tabId: string): void => {
    void tabManagers.get(ref)?.restartTab(tabId, true);
  });

  handle("tabs:open-in-terminal", async (_event, ref: ProjectRef, tabId: string): Promise<void> => {
    await tabManagers.get(ref)?.openInTerminal(tabId);
  });

  /** The tab is on screen: clears its finished-turn mark. */
  on("tabs:seen", (_event, ref: ProjectRef, tabId: string) => {
    tabManagers.get(ref)?.markSeen(tabId);
  });

  /** For tet-ctl. */
  on("editor:report", (_event, ref: ProjectRef, tabId: string, report: EditorReport | null) => {
    records.setEditor(ref, tabId, report);
  });
  on("editor:active", (_event, ref: ProjectRef, tabId: string) => {
    records.setActiveEditor(ref, tabId);
  });

  on("app:notice-shown", (_event, report: NoticeReport) => {
    records.addNotice(report);
  });

  /** Tabs on screen get no turn notification. */
  on("tabs:on-screen", (_event, ref: ProjectRef | null, tabIds: string[]) => {
    tabManagers.setOnScreen(ref, tabIds);
  });

  on("tabs:input", (_event, ref: ProjectRef, tabId: string, data: string) => {
    tabManagers.get(ref)?.write(tabId, data);
  });

  on("tabs:resize", (_event, ref: ProjectRef, tabId: string, cols: number, rows: number) => {
    tabManagers.get(ref)?.handleResize(tabId, cols, rows);
  });

  handle("tabs:starting", (_event, ref: ProjectRef): boolean => {
    return tabManagers.get(ref)?.isStarting() ?? false;
  });
}
