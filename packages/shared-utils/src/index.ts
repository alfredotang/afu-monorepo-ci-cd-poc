export const formatVersion = (app: string, version: string): string => `${app} v${version.replace(/^v/, "")}`;
