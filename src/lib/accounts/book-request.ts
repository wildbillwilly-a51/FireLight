import type { BookDestination } from "../books/destination.ts";

export type RequestStatus = "pending" | "approved" | "declined" | "available" | "withdrawn" | "revoked";

export type BookRequest = {
  id: string;
  title: string;
  author: string;
  note: string;
  status: RequestStatus;
  updatedAt: string;
  decisionNote: string;
  destination: BookDestination;
  reader?: string;
  canShare?: boolean;
  requiresRating?: boolean;
  bookId?: string;
};

export type RequestTitle = { title: string; author: string | null };
export type DeliveryChoice = RequestTitle & { bookId: string; editionId: string; shelf: string; reviewed: boolean };
export type BookRequestView = {
  requests: BookRequest[];
  catalog: RequestTitle[];
  editions: DeliveryChoice[];
  canRequest: boolean;
};
