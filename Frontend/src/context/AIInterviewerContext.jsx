import { createContext, useCallback, useContext, useMemo, useState } from 'react';

const AIInterviewerContext = createContext(null);

export function AIInterviewerProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [launchOptions, setLaunchOptions] = useState({ id: 0 });

  const openInterviewer = useCallback((options = {}) => {
    setLaunchOptions({ ...options, id: Date.now() });
    setOpen(true);
  }, []);
  const closeInterviewer = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({
    open,
    launchOptions,
    openInterviewer,
    closeInterviewer,
  }), [closeInterviewer, launchOptions, open, openInterviewer]);

  return <AIInterviewerContext.Provider value={value}>{children}</AIInterviewerContext.Provider>;
}

export function useAIInterviewerPanel() {
  const context = useContext(AIInterviewerContext);
  if (!context) throw new Error('useAIInterviewerPanel must be used inside AIInterviewerProvider.');
  return context;
}

export function useAIInterviewerLauncher() {
  const context = useContext(AIInterviewerContext);
  return context?.openInterviewer || (() => {});
}
