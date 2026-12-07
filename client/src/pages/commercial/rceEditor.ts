import { createContext, useContext } from "react";

/**
 * Which of the RCE labor units forms is open: a New / Edit form of an assembly, an Add / Edit form of an own-hours unit (id null: a new
 * one), or an assembly's inline Void reason box (it is a form too: Edit on the same card is greyed while it is open).
 */
export interface OpenForm {
  kind: "assembly" | "unit" | "void";
  id: string | null;
}

export interface RceEditorState {
  open: OpenForm | null;
  /** Why the last form was closed for the person (its record vanished), until the next form opens. */
  notice: string | null;
  start: (form: OpenForm) => void;
  /** Close the open form; `notice` says why when it was not the person's own doing. */
  close: (notice?: string) => void;
}

/** Why the other New / Add / Edit / Void buttons are greyed while a form is open - they must never throw away what is being typed. */
export const OPEN_FORM_REASON = "Finish or cancel the open form first";

/**
 * The ONE open form of the "RCE labor units" section, shared by that section and by "Search NECA rows" (a search result's Edit opens the
 * same form in the section; there is no second copy of it).
 */
export const RceEditorContext = createContext<RceEditorState>({ open: null, notice: null, start: () => {}, close: () => {} });
export const useRceEditor = () => useContext(RceEditorContext);
