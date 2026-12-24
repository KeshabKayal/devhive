export interface Invoice {
  id: string;
  number: string;
  email: string;
  dueOn: string;
}

export interface InvoiceStore {
  overdueWithoutReminder(today: string): Promise<Invoice[]>;
  markReminded(id: string, at: Date): Promise<void>;
}
