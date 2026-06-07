export type ReservationStatus = "reserved" | "active" | "returned" | "cancelled";
export type MessageType = "pickup_confirmation" | "return_3d" | "return_24h";
export type MessageStatus = "pending" | "sending" | "sent" | "cancelled" | "failed" | "skipped";

export interface Reservation {
  id: string;
  fleetfinesse_id: string;
  customer_name: string;
  customer_phone: string;
  vehicle_year: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  pickup_at: string;   // ISO timestamptz
  return_at: string;
  status: ReservationStatus;
  raw_payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ScheduledMessage {
  id: string;
  reservation_id: string;
  message_type: MessageType;
  send_at: string;
  status: MessageStatus;
  rendered_body: string;
  to_phone: string;
  twilio_sid: string | null;
  twilio_error: string | null;
  attempts: number;
  sent_at: string | null;
  created_at: string;
}
