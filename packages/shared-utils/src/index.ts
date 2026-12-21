export const formatVersion = (app: string, version: string): string => `${app} v${version.trim().replace(/^v/, "")}`;
