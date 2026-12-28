import { useCallback, useEffect, useState } from "react";
import type { ThemeMode } from "@/types/api";
import { readPref, writePref } from "@/lib/utils";

function applyThemeToDom(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.dataset.theme = mode;
    root.style.colorScheme = mode;
  } else {
    delete root.dataset.theme;
    root.style.colorScheme = "light dark";
  }
}

function getSystemDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = readPref("nbtool.theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);

  useEffect(() => {
    applyThemeToDom(mode);
  }, [mode]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    setModeState(next);
    if (next === "system") {
      try {
        localStorage.removeItem("nbtool.theme");
      } catch {
        // ignore
      }
    } else {
      writePref("nbtool.theme", next);
    }
  }, []);

  const resolvedTheme: "light" | "dark" =
    mode === "system" ? (systemDark ? "dark" : "light") : mode;

  const cycleTheme = useCallback(() => {
    setTheme(mode === "system" ? "light" : mode === "light" ? "dark" : "system");
  }, [mode, setTheme]);

  return { mode, resolvedTheme, setTheme, cycleTheme };
}
