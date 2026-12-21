export const formatVersion = (app: string, version: string): string => `${app.trim()} v${version.trim().replace(/^v/, "")}`;
