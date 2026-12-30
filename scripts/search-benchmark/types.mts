interface Query {
  id: string;
  text: string;
  relevant: string[];
  irrelevant: string[];
}

export interface Dataset {
  dataset: 'faq' | 'miracl';
  scope: 'small' | 'large';
  documents: { id: string; title: string; text: string }[];
  queries: Query[];
  originalQueries?: Query[];
}

export interface Row {
  id: string;
  relevant: string[];
  irrelevant: string[];
  equivalent?: string[];
  top: string[];
  candidates?: string[];
}

export interface Run {
  version: 1;
  dataset: Dataset['dataset'];
  scope: Dataset['scope'];
  inputHash: string;
  commit: string;
  backend: string;
  method: string;
  settings: Record<string, string | number>;
  rows: Row[];
  originalRows?: Row[];
}
