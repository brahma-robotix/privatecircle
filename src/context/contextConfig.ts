export const STORAGE_KEY = 'privatecircle_prototype_v3';

export interface ProviderBootstrapProps {
  children: React.ReactNode;
  isTestEnv: boolean;
  useSupabaseState: boolean;
  saved: Record<string, any> | null;
}

export const formatCurrentTime = (): string => {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};
