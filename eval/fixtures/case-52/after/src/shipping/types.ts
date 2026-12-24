export interface LabelRequest {
  reference: string;
  weightGrams: number;
  postalCode: string;
}

export interface Label {
  trackingNumber: string;
  pdfUrl: string;
}
