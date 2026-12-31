// Stands in for astro:env/server, which only an Astro build has. Tests set the variables.
export const variables: Record<string, string | undefined> = {};

export const getSecret = (key: string): string | undefined => variables[key];
