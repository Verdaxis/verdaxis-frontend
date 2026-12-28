import { createContext, useContext } from 'react';

export const StartInChatContext = createContext<((text: string) => void) | undefined>(undefined);
export const useStartInChat = () => useContext(StartInChatContext);
