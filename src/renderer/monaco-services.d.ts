// monaco-editor ships no declarations for its internals; these are what `editor/diff-menu.ts` takes of
// them, through `editor/monaco-core.ts`.
declare module "monaco-editor/base/common/actions.js" {
  export interface IAction {
    readonly id: string;
  }

  export class Separator implements IAction {
    /** The lists that have any, one between each two of them. */
    static join(...actionLists: readonly (readonly IAction[])[]): readonly IAction[];
    readonly id: string;
  }

  export function toAction(props: { id: string; label: string; run: () => void }): IAction;
}

declare module "monaco-editor/platform/contextview/browser/contextView.js" {
  import type { IAction } from "monaco-editor/base/common/actions.js";

  export interface IContextMenuDelegate {
    domForShadowRoot?: HTMLElement;
    getAnchor: () => { x: number; y: number };
    getActions?: () => readonly IAction[];
    autoSelectFirstItem?: boolean;
  }

  export interface IContextMenuService {
    showContextMenu(delegate: IContextMenuDelegate): void;
  }

  export const IContextMenuService: unique symbol;
}

declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  import type { IContextMenuService } from "monaco-editor/platform/contextview/browser/contextView.js";

  export const StandaloneServices: { get(service: typeof IContextMenuService): IContextMenuService };
}
