export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  tenantAdmin: boolean;
}

export interface Me {
  user: { id: string; email: string; displayName: string; preferredLanguage: 'en' | 'fr' | null };
  tenants: CompanySummary[];
}

export interface ActiveCompany {
  id: string;
  name: string;
  slug: string;
  tenantAdmin: boolean;
  settings: { productName: string; logoUrl: string | null; defaultLanguage: 'en' | 'fr' } | null;
}

export interface ProjectSummary {
  id: string;
  key: string;
  name: string;
  createdAt: string;
}
