export function useIncomingFiles(): {
  files: { uri: string; name: string }[];
  clear?: () => void;
} {
  return { files: [] };
}
