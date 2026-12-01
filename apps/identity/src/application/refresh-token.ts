const FORMAT =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{32,128})$/;

export interface ParsedRefreshToken {
  familyId: string;
  secret: string;
}

export const RefreshToken = {
  compose(familyId: string, secret: string): string {
    return `${familyId}.${secret}`;
  },

  parse(token: string): ParsedRefreshToken | null {
    const match = FORMAT.exec(token);
    if (match?.[1] === undefined || match[2] === undefined) {
      return null;
    }
    return { familyId: match[1], secret: match[2] };
  },
};
