import React, { createContext, useContext, useLayoutEffect, useState } from 'react';
import { StartInChatContext, useStartInChat } from './StartInChat';

const EditCount = createContext<React.Dispatch<React.SetStateAction<number>> | null>(null);

/** Starting a chat unmounts all settings, including edits in sibling panels. */
export function SettingsScope({ children }: React.PropsWithChildren) {
  const start = useStartInChat();
  const [edits, setEdits] = useState(0);
  return (
    <EditCount.Provider value={setEdits}>
      <StartInChatContext.Provider value={edits ? undefined : start}>
        {children}
      </StartInChatContext.Provider>
    </EditCount.Provider>
  );
}

export function useSettingsEdit(active: boolean) {
  const setEdits = useContext(EditCount);
  useLayoutEffect(() => {
    if (!active || !setEdits) return;
    setEdits((count) => count + 1);
    return () => setEdits((count) => count - 1);
  }, [active, setEdits]);
}
