import React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Banknote,
  Bell,
  BellRing,
  Bike,
  Bus,
  Calendar,
  Camera,
  Car,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Contact,
  Copy,
  Download,
  ExternalLink,
  Filter,
  Flag,
  Footprints,
  Globe,
  Home,
  Hotel,
  Landmark,
  Mail,
  MapPin,
  MessageSquare,
  Moon,
  Mountain,
  Navigation,
  Pencil,
  Phone,
  Plane,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  Route,
  Scale,
  Search,
  Send,
  Share2,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Sun,
  Ticket,
  Train,
  Trash2,
  Users,
  Utensils,
  Wallet,
  X,
} from 'lucide-react';
import type { ExpenseCategory, TravelMode } from '../shared/types.ts';

interface IconProps {
  className?: string;
}

export function SunIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Sun className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function MoonIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Moon className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function RouteCompassIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Compass className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function MapRouteIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Route className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function PinMarkerIcon({ className = 'w-4 h-4' }: IconProps) {
  return <MapPin className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function NavigationIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Navigation className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function FlagIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Flag className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function CalendarIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Calendar className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function PlusIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Plus className={className} strokeWidth={2} aria-hidden="true" />;
}

export function CloseIcon({ className = 'w-4 h-4' }: IconProps) {
  return <X className={className} strokeWidth={2} aria-hidden="true" />;
}

export function ArrowUpIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowUp className={className} strokeWidth={1.9} aria-hidden="true" />;
}

export function ArrowDownIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowDown className={className} strokeWidth={1.9} aria-hidden="true" />;
}

export function ArrowLeftIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowLeft className={className} strokeWidth={1.9} aria-hidden="true" />;
}

export function ArrowRightIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowRight className={className} strokeWidth={1.9} aria-hidden="true" />;
}

export function ArrowUpDownIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowUpDown className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ScaleArrowsIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ArrowLeftRight className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function FilterIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Filter className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function SearchIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Search className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function CopyIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Copy className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function EditIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Pencil className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function TrashIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Trash2 className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function DownloadIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Download className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function PrinterIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Printer className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function MailIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Mail className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function PhoneIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Phone className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ContactIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Contact className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function MessageIcon({ className = 'w-4 h-4' }: IconProps) {
  return <MessageSquare className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function SendIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Send className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function BellIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Bell className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function BellRingIcon({ className = 'w-4 h-4' }: IconProps) {
  return <BellRing className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function UsersIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Users className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ShieldCheckIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ShieldCheck className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function QrCodeIcon({ className = 'w-4 h-4' }: IconProps) {
  return <QrCode className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function SmartphoneIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Smartphone className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function TravelModeIcon({
  mode,
  className = 'w-4 h-4',
}: {
  mode: TravelMode;
  className?: string;
}) {
  switch (mode) {
    case 'train':
      return <Train className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'car_cab':
      return <Car className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'bus':
      return <Bus className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'flight':
      return <Plane className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'bike':
      return <Bike className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'walking':
      return <Footprints className={className} strokeWidth={1.8} aria-hidden="true" />;
  }
}

export function CategoryIcon({
  category,
  className = 'w-4 h-4',
}: {
  category: ExpenseCategory;
  className?: string;
}) {
  switch (category) {
    case 'stay':
      return <Hotel className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'food':
      return <Utensils className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'transport':
      return <Car className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'activities':
      return <Ticket className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'shopping':
      return <ShoppingBag className={className} strokeWidth={1.8} aria-hidden="true" />;
    case 'other':
    default:
      return <Wallet className={className} strokeWidth={1.8} aria-hidden="true" />;
  }
}

export function CheckIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Check className={className} strokeWidth={2.2} aria-hidden="true" />;
}

export function CheckCircleIcon({ className = 'w-4 h-4' }: IconProps) {
  return <CheckCircle2 className={className} strokeWidth={1.9} aria-hidden="true" />;
}

export function ClockIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Clock className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function HomeIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Home className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function WalletIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Wallet className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ReceiptIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Receipt className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function BanknoteIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Banknote className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ScaleIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Scale className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function HotelIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Hotel className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function UtensilsIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Utensils className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ShoppingBagIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ShoppingBag className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function TicketIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Ticket className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function SparklesIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Sparkles className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function GlobeIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Globe className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ShareIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Share2 className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function AlertTriangleIcon({ className = 'w-4 h-4' }: IconProps) {
  return <AlertTriangle className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function RefreshIcon({ className = 'w-4 h-4' }: IconProps) {
  return <RefreshCw className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function ExternalLinkIcon({ className = 'w-4 h-4' }: IconProps) {
  return <ExternalLink className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function CameraIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Camera className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function LandmarkIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Landmark className={className} strokeWidth={1.8} aria-hidden="true" />;
}

export function MountainIcon({ className = 'w-4 h-4' }: IconProps) {
  return <Mountain className={className} strokeWidth={1.8} aria-hidden="true" />;
}
