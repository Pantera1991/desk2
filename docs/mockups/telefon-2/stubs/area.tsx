// The parts of the screen that belong to the phone: the island, the line at the bottom, the bar of Android.
import React, { createContext, useContext } from 'react';
const insets = () => (window as any).__scene.insets as { top: number; right: number; bottom: number; left: number };
export const SafeAreaInsetsContext = createContext<any>(null);
export const initialWindowMetrics = null;
export const SafeAreaProvider = ({ children }: any) => <SafeAreaInsetsContext.Provider value={insets()}>{children}</SafeAreaInsetsContext.Provider>;
export const useSafeAreaInsets = () => useContext(SafeAreaInsetsContext) ?? insets();
export const SafeAreaView = ({ children }: any) => children;
