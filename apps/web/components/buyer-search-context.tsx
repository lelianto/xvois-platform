"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import type { SearchVoiceLanguage } from "@/lib/search-transcript";

type SearchHandoff = { question: string; language: SearchVoiceLanguage };
type BuyerSearch = {
  handoff: SearchHandoff | null;
  setHandoff: (handoff: SearchHandoff | null) => void;
  trigger: HTMLElement | null;
  setTrigger: (trigger: HTMLElement | null) => void;
};

const Context = createContext<BuyerSearch | null>(null);

export function BuyerSearchProvider({ children }: { children: ReactNode }) {
  const [handoff, setHandoff] = useState<SearchHandoff | null>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  return <Context.Provider value={{ handoff, setHandoff, trigger, setTrigger }}>{children}</Context.Provider>;
}

export function useBuyerSearch() {
  return useContext(Context);
}
