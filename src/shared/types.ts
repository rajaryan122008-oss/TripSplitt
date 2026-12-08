export type TravelMode =
  | 'car_cab'
  | 'bus'
  | 'train'
  | 'flight'
  | 'bike'
  | 'walking';

export type ExpenseCategory =
  | 'stay'
  | 'food'
  | 'transport'
  | 'activities'
  | 'shopping'
  | 'other';

export type SplitType = 'equal' | 'exact';

export type MemberRole = 'admin' | 'member';
export type MemberStatus = 'active' | 'left';
export type TripStatus = 'active' | 'closed';

export interface Trip {
  id: string;
  joinCode: string;
  name: string;
  origin: string;
  destination: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  currency: string;  // INR, USD, EUR, GBP, JPY, etc.
  status: TripStatus;
  version: number;
  createdAt: string;
  closedAt: string | null;
}

export interface TripMember {
  id: string;
  tripId: string;
  name: string;
  role: MemberRole;
  status: MemberStatus;
  joinedAt: string; // ISO datetime YYYY-MM-DDTHH:mm
  leftAt: string | null;
  email: string;
  phone: string;
  upiId: string;
  upiQr: string;
  contactNote: string;
}

export interface TripMessage {
  id: string;
  tripId: string;
  senderMemberId: string;
  senderName: string;
  recipientMemberId: string | null; // null = broadcast to all trip members
  recipientName: string | null;
  body: string;
  createdAt: string;
}

export interface PollOption {
  id: string;
  pollId: string;
  position: number;
  label: string;
  voterMemberIds: string[];
}

export interface TripPoll {
  id: string;
  tripId: string;
  question: string;
  stopName: string;
  allowMultiple: boolean;
  status: 'open' | 'closed';
  createdByMemberId: string;
  createdByName: string;
  createdAt: string;
  options: PollOption[];
}

export interface TripStop {
  id: string;
  tripId: string;
  position: number;
  name: string;
  stopType: 'origin' | 'intermediate' | 'destination';
  arrivalAt: string | null;   // YYYY-MM-DDTHH:mm
  departureAt: string | null; // YYYY-MM-DDTHH:mm
  durationLabel: string;
  notes: string;
  travelModeToNext: TravelMode | null;
}

export interface ExpenseSplit {
  memberId: string;
  amountMinor: number; // Integer minor units (paise / cents)
}

export interface TripExpense {
  id: string;
  tripId: string;
  title: string;
  description?: string;
  amountMinor: number;
  category: ExpenseCategory;
  expenseDate: string; // YYYY-MM-DDTHH:mm
  isFixedAdvance: boolean;
  paidByMemberId: string;
  splitType: SplitType;
  includedOverrideIds: string[];
  splits: ExpenseSplit[];
  createdByMemberId: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  tripId: string;
  actorName: string;
  action: string;
  details: string;
  createdAt: string;
}

export interface SettlementPaymentRecord {
  id: string;
  tripId: string;
  fromMemberId: string;
  toMemberId: string;
  amountMinor: number;
  markedPaidAt: string;
}

export interface TripNotification {
  id: string;
  tripId: string;
  tripName?: string;
  tripJoinCode?: string;
  recipientMemberId: string;
  senderMemberId?: string;
  senderName: string;
  amountMinor: number;
  currency: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export interface FullTripData {
  trip: Trip;
  members: TripMember[];
  stops: TripStop[];
  expenses: TripExpense[];
  auditLog: AuditEntry[];
  settlementRecords: SettlementPaymentRecord[];
  messages: TripMessage[];
  polls: TripPoll[];
  notifications: TripNotification[];
}

export interface DestinationImageInfo {
  destination: string;
  imageUrl: string;
  altText: string;
  attribution: string;
  source: 'wikivoyage' | 'wikipedia' | 'commons' | 'fallback';
  cached: boolean;
}

export interface TripSummary {
  id: string;
  joinCode: string;
  name: string;
  origin: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: string;
  status: TripStatus;
  memberCount: number;
  memberNames?: string[];
  stopCount: number;
  totalMinor: number;
  pendingTransferCount: number;
  totalTransferCount: number;
  pendingTransferMinor: number;
  coverImageUrl?: string;
  coverImageAlt?: string;
  coverImageAttribution?: string;
}

export interface GuideRecommendationItem {
  name: string;
  description: string;
  points?: string[];
  bestTimeOrHours?: string;
  travelTip?: string;
  locationNote?: string;
  imageUrl?: string;
}

export interface GuideCategories {
  attractions: GuideRecommendationItem[];
  hiddenGems: GuideRecommendationItem[];
  sightseeing: GuideRecommendationItem[];
  restaurants: GuideRecommendationItem[];
  localDishes: GuideRecommendationItem[];
}

export interface GroundingSourceLink {
  title: string;
  uri: string;
}

export interface StopSuggestionResult {
  stopName: string;
  destinationContext?: string;
  estimatedTravelTime: string;
  overview?: string;
  placesToVisit: string[];
  localFood: string[];
  categories?: GuideCategories;
  travelTips?: string[];
  groundingSources?: GroundingSourceLink[];
  generatedAt?: string;
  cached?: boolean;
  source: 'gemini-grounded' | 'gemini' | 'wikivoyage' | 'curated-fallback';
  note?: string;
}
