import { create } from "zustand";

/** Whether the Findings screen is open. What it shows is read anew each time it opens. */
interface FindingsState {
  screenOpen: boolean;
  openScreen: () => void;
  closeScreen: () => void;
}

export const useFindingsStore = create<FindingsState>((set) => ({
  screenOpen: false,
  openScreen: () => set({ screenOpen: true }),
  closeScreen: () => set({ screenOpen: false }),
}));
