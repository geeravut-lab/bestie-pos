export { HomeToday, loadHomeToday } from './HomeToday';
export { HelpPage, LESSONS } from './HelpPage';
export { AiUsagePage, monthRange } from './AiUsagePage';
export { AuditPage } from './AuditPage';
export { BillingPage } from './BillingPage';
export { BrandingPage } from './BrandingPage';
export { CardImagesPage } from './CardImagesPage';
export { CryptoPage } from './CryptoPage';
export { CustomerPicker } from './CustomerPicker';
export { CustomersPage } from './CustomersPage';
export { DevicesPage } from './DevicesPage';
export { LineSettingsPage } from './LineSettingsPage';
export { MenuPage } from './MenuPage';
export { ModulesPage } from './ModulesPage';
export { ReportsPage } from './ReportsPage';
export { StaffPage } from './StaffPage';
export { TaxInvoicePanel } from './TaxInvoicePanel';
export { TendersPage } from './TendersPage';
export { ThemePage } from './ThemePage';
export { AiPromptsPage, AiSettingsPage } from './AiPages';
export { useRemote } from './useRemote';
export { explainShift, translateText } from './aiApi';
export type { ShiftExplained } from './aiApi';
export { PrintPortal } from './PrintPortal';
export { loadMenu } from './menuData';
export {
  PlanCanvas,
  PlanEditor,
  PlanSeats,
  RoomPlan,
  ROOM_SIZE,
  drawnBox,
  placeAll,
  roomBox,
  saveRoomLayout,
} from './PlanBoard';
export type { PlanEditorTexts, PlanThing, RoomPlanItem } from './PlanBoard';
export type { Cat, Group, Item, Menu, Opt } from './menuData';
import { PnlPage } from './PnlPage';
import { EventsPage } from './EventsPage';
import { OffMenuPage } from './OffMenuPage';
import { GuestsZonesPage } from './GuestsZonesPage';
import { MenuLensesPage } from './MenuLensesPage';
import { HelpPage } from './HelpPage';
import type { ReactNode } from 'react';
import { karaokePlayerRoomFromPath } from '@bestie/core';
import type { PageContext } from '@bestie/auth';
import { AiUsagePage } from './AiUsagePage';
import { AppointmentsPage } from './AppointmentsPage';
import { KaraokePage } from './KaraokePage';
import { KaraokeBookingsPage } from './KaraokeBookingsPage';
import { DeliveryPage } from './DeliveryPage';
import { FridgesPage } from './FridgesPage';
import { FoodSafetyPage } from './FoodSafetyPage';
import { EquipmentPage } from './EquipmentPage';
import { PortalFeedPage } from './PortalFeedPage';
import { FolioPage } from './FolioPage';
import { HqPage } from './HqPage';
import { BriefPage } from './BriefPage';
import { AnalyticsPage } from './AnalyticsPage';
import { PlatformAdminsPage } from './PlatformAdminsPage';
import { OrgMembersPage } from './OrgMembersPage';
import { CasesPage } from './CasesPage';
import { FlagsPage } from './FlagsPage';
import { CreditPage } from './CreditPage';
import { PointsPage } from './PointsPage';
import { TimeClockPage } from './TimeClockPage';
import { WaitlistPage } from './WaitlistPage';
import { HubPage } from './HubPage';
import { MarketingPage } from './MarketingPage';
import { StampsPage } from './StampsPage';
import { ToursPage } from './ToursPage';
import { KpiPage } from './KpiPage';
import { ReconcilePage } from './ReconcilePage';
import { StockSmartPage } from './StockSmartPage';
import { MenuImportPage } from './MenuImportPage';
import { MenuProfitPage } from './MenuProfitPage';
import { PromotionsPage } from './PromotionsPage';
import { UpsellPage } from './UpsellPage';
import { KioskPage } from './KioskPage';
import { KaraokePlayerPage } from './KaraokePlayerPage';
import { TranslatePage } from './TranslatePage';
import { CommissionPage } from './CommissionPage';
import { PackagesPage } from './PackagesPage';
import { HairStylesPage } from './HairStylesPage';
import { DaysOffPage } from './DaysOffPage';
import { AccountingPage } from './AccountingPage';
import { SpaAdvisorPage } from './SpaAdvisorPage';
import { NetworkPage } from './NetworkPage';
import { GroupBookingPage } from './GroupBookingPage';
import { ResourcesPage } from './ResourcesPage';
import { AskShopPage } from './AskShopPage';
import { FeedbackPage } from './FeedbackPage';
import { RolesPage } from './RolesPage';
import { ShopInfoPage } from './ShopInfoPage';
import { StockPage } from './StockPage';
import { AuditPage } from './AuditPage';
import { AiPromptsPage, AiSettingsPage } from './AiPages';
import { BillingPage } from './BillingPage';
import { BrandingPage } from './BrandingPage';
import { CardImagesPage } from './CardImagesPage';
import { CryptoPage } from './CryptoPage';
import { CustomersPage } from './CustomersPage';
import { DevicesPage } from './DevicesPage';
import { LabelsPage } from './LabelsPage';
import { LineSettingsPage } from './LineSettingsPage';
import { MenuPage } from './MenuPage';
import { ModulesPage } from './ModulesPage';
import { ReportsPage } from './ReportsPage';
import { StaffPage } from './StaffPage';
import { TendersPage } from './TendersPage';
import { ThemePage } from './ThemePage';

/** Back-office pages by path. Mounted by apps/pos and apps/admin through `AuthApp pages={adminPages}`. */
export function adminPages(ctx: PageContext): ReactNode | null {
  if (ctx.path === '/help') return <HelpPage ctx={ctx} />;
  if (ctx.path === '/admin/audit' || ctx.path.startsWith('/admin/audit/'))
    return <AuditPage ctx={ctx} />;
  if (ctx.path === '/admin/branding' || ctx.path.startsWith('/admin/branding/'))
    return <BrandingPage ctx={ctx} />;
  if (ctx.path === '/ai/usage') return <AiUsagePage ctx={ctx} />;
  if (ctx.path === '/calendar') return <AppointmentsPage ctx={ctx} />;
  if (ctx.path === '/folio') return <FolioPage ctx={ctx} />;
  if (ctx.path === '/delivery') return <DeliveryPage ctx={ctx} />;
  if (ctx.path === '/fridges') return <FridgesPage ctx={ctx} />;
  if (ctx.path === '/food-safety') return <FoodSafetyPage ctx={ctx} />;
  if (ctx.path === '/equipment') return <EquipmentPage ctx={ctx} />;
  if (ctx.path === '/portal') return <PortalFeedPage ctx={ctx} />;
  if (ctx.path === '/kiosk') return <KioskPage ctx={ctx} />;
  if (ctx.path === '/hq' || ctx.path === '/dashboard') return <HqPage ctx={ctx} />;
  if (ctx.path === '/pnl') return <PnlPage ctx={ctx} />;
  if (ctx.path === '/events') return <EventsPage ctx={ctx} />;
  if (ctx.path === '/offmenu') return <OffMenuPage ctx={ctx} />;
  if (ctx.path === '/guests-zones') return <GuestsZonesPage ctx={ctx} />;
  if (ctx.path === '/menu-lenses') return <MenuLensesPage ctx={ctx} />;
  if (ctx.path === '/credit') return <CreditPage ctx={ctx} />;
  if (ctx.path === '/points') return <PointsPage ctx={ctx} />;
  if (ctx.path === '/waitlist') return <WaitlistPage ctx={ctx} />;
  if (ctx.path === '/timeclock') return <TimeClockPage ctx={ctx} />;
  if (ctx.path === '/menu-profit') return <MenuProfitPage ctx={ctx} />;
  if (ctx.path === '/promotions') return <PromotionsPage ctx={ctx} />;
  if (ctx.path === '/upsell') return <UpsellPage ctx={ctx} />;
  if (ctx.path === '/kpi') return <KpiPage ctx={ctx} />;
  if (ctx.path === '/brief') return <BriefPage ctx={ctx} />;
  if (ctx.path === '/cases') return <CasesPage ctx={ctx} />;
  if (ctx.path === '/stamps') return <StampsPage ctx={ctx} />;
  if (ctx.path === '/tours') return <ToursPage ctx={ctx} />;
  if (ctx.path === '/marketing') return <MarketingPage ctx={ctx} />;
  if (ctx.path === '/integrations') return <HubPage ctx={ctx} />;
  if (ctx.path === '/reconcile') return <ReconcilePage ctx={ctx} />;
  if (ctx.path === '/stock/insights') return <StockSmartPage ctx={ctx} />;
  if (ctx.path === '/menu/import') return <MenuImportPage ctx={ctx} />;
  if (ctx.path === '/karaoke') return <KaraokePage ctx={ctx} />;
  if (ctx.path === '/karaoke/bookings') return <KaraokeBookingsPage ctx={ctx} />;
  const playerRoom = karaokePlayerRoomFromPath(ctx.path);
  if (playerRoom) return <KaraokePlayerPage ctx={ctx} roomId={playerRoom} />;
  if (ctx.path === '/translate') return <TranslatePage ctx={ctx} />;
  if (ctx.path === '/commission') return <CommissionPage ctx={ctx} />;
  if (ctx.path === '/packages') return <PackagesPage ctx={ctx} />;
  if (ctx.path === '/labels') return <LabelsPage ctx={ctx} />;
  if (ctx.path === '/resources') return <ResourcesPage ctx={ctx} />;
  if (ctx.path === '/hair-styles') return <HairStylesPage ctx={ctx} />;
  if (ctx.path === '/spa-advisor') return <SpaAdvisorPage ctx={ctx} />;
  if (ctx.path === '/settings/accounting') return <AccountingPage ctx={ctx} />;
  if (ctx.path === '/network') return <NetworkPage ctx={ctx} />;
  if (ctx.path === '/days-off') return <DaysOffPage ctx={ctx} />;
  if (ctx.path === '/group-booking') return <GroupBookingPage ctx={ctx} />;
  if (ctx.path === '/ask') return <AskShopPage ctx={ctx} />;
  if (ctx.path === '/feedback') return <FeedbackPage ctx={ctx} />;
  if (ctx.path === '/settings/info') return <ShopInfoPage ctx={ctx} />;
  if (ctx.path === '/admin/line') return <LineSettingsPage ctx={ctx} />;
  if (ctx.path === '/admin/cards') return <CardImagesPage ctx={ctx} />;
  if (ctx.path === '/admin/flags') return <FlagsPage ctx={ctx} />;
  if (ctx.path === '/admin/analytics') return <AnalyticsPage ctx={ctx} />;
  if (ctx.path === '/admin/platform-admins') return <PlatformAdminsPage ctx={ctx} />;
  if (ctx.path === '/admin/org-members') return <OrgMembersPage ctx={ctx} />;
  if (ctx.isPlatformAdmin && ctx.path === '/ai')
    return <AiSettingsPage ctx={ctx} onNavigate={ctx.navigate} />;
  // everyone else who opens the AI card (an owner / manager) gets the assistant for their own shop; the provider settings are the platform administrator's
  if (ctx.path === '/ai') return <AskShopPage ctx={ctx} />;
  if (ctx.path === '/admin/ai/prompts')
    return <AiPromptsPage ctx={ctx} onNavigate={ctx.navigate} />;
  if (ctx.path === '/settings/billing') return <BillingPage ctx={ctx} />;
  if (ctx.path === '/settings/theme') return <ThemePage ctx={ctx} />;
  if (ctx.path === '/settings/tenders') return <TendersPage ctx={ctx} />;
  if (ctx.path === '/menu') return <MenuPage ctx={ctx} />;
  if (ctx.path === '/modules') return <ModulesPage ctx={ctx} />;
  if (ctx.path === '/staff') return <StaffPage ctx={ctx} />;
  if (ctx.path === '/stock') return <StockPage ctx={ctx} />;
  if (ctx.path === '/staff/roles') return <RolesPage ctx={ctx} />;
  if (ctx.path === '/crypto') return <CryptoPage ctx={ctx} />;
  if (ctx.path === '/customers') return <CustomersPage ctx={ctx} />;
  if (ctx.path === '/reports') return <ReportsPage ctx={ctx} />;
  if (ctx.path === '/devices') return <DevicesPage ctx={ctx} />;
  return null;
}
