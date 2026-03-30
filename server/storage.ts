// Minimal storage - this app primarily uses in-memory job processing
// No database persistence needed for the PDF parsing workflow

export interface IStorage {
  // placeholder - app uses in-memory job Map in routes.ts
}

export class DatabaseStorage implements IStorage {}

export const storage = new DatabaseStorage();
