"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangleIcon,
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCheckIcon,
  ExternalLinkIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  PlugIcon,
  SearchIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { QuickAccountsSheet } from "@/components/settings/quick-accounts-sheet";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import {
  deactivateClient,
  reactivateClient,
  unarchiveClient,
  verifyAllMappings,
} from "@/app/settings/actions";
import { formatRelativeTime } from "@/lib/dashboard/format";
import { Input } from "@/components/ui/input";
import { SegmentedFilter } from "@/components/ui/segmented-filter";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { PLATFORM_LABELS, PLATFORM_ORDER } from "@/lib/connectors/platform-labels";
import type { Platform } from "@/lib/connectors/types";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { ClientVisibilityChips } from "@/components/settings/client-visibility";
import { ClientsBulkBar } from "@/components/settings/clients-bulk-bar";

interface ClientAccount {
  platform: Platform;
  active: boolean;
  verifiedAt: Date | null;
  verifiedStatus: "ok" | "no_data" | "error" | null;
  lastError: string | null;
}

interface ClientListItem {
  id: string;
  name: string;
  timezone: string;
  active: boolean;
  archived: boolean;
  showOnDashboard: boolean;
  excludedPlatforms: Platform[];
  accounts: ClientAccount[];
  lastUpdatedAt: Date | null;
}

type AccountState = "working" | "quiet" | "broken" | "unchecked" | "paused" | "missing";

function accountState(account: ClientAccount): AccountState {
  if (!account.active) return "paused";
  if (!account.verifiedAt) return "unchecked";
  if (account.verifiedStatus === "error") return "broken";
  if (account.verifiedStatus === "no_data") return "quiet";
  return "working";
}

// Every platform gets a chip, coloured by state, so a row reads at a
// glance: green working, gold connected but quiet, red not working, grey
// not connected.
const STATE_STYLE: Record<AccountState, { chip: string; label: string }> = {
  working: { chip: "border border-success/25 bg-success/10 text-success", label: "Connected and working" },
  quiet: { chip: "border border-warning/30 bg-warning/10 text-warning", label: "Connected, but no recent data" },
  broken: { chip: "border border-destructive/30 bg-destructive/10 font-medium text-destructive", label: "Connected, but not working" },
  unchecked: { chip: "border border-dashed border-primary/40 bg-primary/5 text-primary", label: "Connected, not checked yet" },
  paused: { chip: "border border-border bg-muted text-muted-foreground line-through", label: "Connected, but turned off" },
  missing: { chip: "border border-border bg-transparent text-muted-foreground/60", label: "Not connected" },
};

// Order and wording of the legend above the table.
const LEGEND: AccountState[] = ["working", "quiet", "broken", "unchecked", "missing"];

function Chip({ state, children }: { state: AccountState; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium whitespace-nowrap",
        STATE_STYLE[state].chip,
      )}
    >
      {state === "broken" && <AlertTriangleIcon className="size-3" aria-hidden />}
      {children}
    </span>
  );
}

// Short names so a client with every platform still fits on one line.
const SHORT_LABEL: Record<Platform, string> = {
  lead_dashboard: "Leads",
  ghl: "GHL",
  google_ads: "G Ads",
  meta: "Meta",
  ga4: "GA4",
  search_console: "GSC",
  ahrefs: "Ahrefs",
  openphone: "Phone",
};

type StatusFilter = "all" | "attention" | "unchecked" | "none" | "hidden" | "paused" | "archived";

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "attention", label: "Needs attention" },
  { value: "unchecked", label: "Not checked" },
  { value: "none", label: "No accounts" },
  { value: "hidden", label: "Hidden from dashboard" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
];

function needsAttention(client: ClientListItem) {
  return client.active && client.accounts.some((a) => accountState(a) === "broken");
}
function hasUnchecked(client: ClientListItem) {
  return client.active && client.accounts.some((a) => accountState(a) === "unchecked");
}

function matchesStatus(client: ClientListItem, filter: StatusFilter) {
  // Archived clients only appear under their own filter.
  if (filter === "archived") return client.archived;
  if (client.archived) return false;
  if (filter === "attention") return needsAttention(client);
  if (filter === "unchecked") return hasUnchecked(client);
  if (filter === "none") return client.accounts.length === 0;
  if (filter === "hidden") return !client.showOnDashboard;
  if (filter === "paused") return !client.active;
  return true;
}

interface Health {
  label: string;
  tone: "good" | "warn" | "bad" | "muted";
  // Lower sorts first: problems at the top when sorting by health.
  rank: number;
}

function healthOf(client: ClientListItem): Health {
  if (client.archived) return { label: "Archived", tone: "muted", rank: 5 };
  if (!client.active) return { label: "Paused", tone: "muted", rank: 4 };
  if (client.accounts.length === 0) return { label: "No accounts yet", tone: "warn", rank: 1 };
  const states = client.accounts.map(accountState);
  const broken = states.filter((s) => s === "broken").length;
  const unchecked = states.filter((s) => s === "unchecked").length;
  if (broken > 0) return { label: `${broken} not working`, tone: "bad", rank: 0 };
  if (unchecked > 0) return { label: `${unchecked} not checked`, tone: "warn", rank: 2 };
  return { label: "All working", tone: "good", rank: 3 };
}

const HEALTH_TONE: Record<Health["tone"], string> = {
  good: "text-success",
  warn: "text-warning",
  bad: "text-destructive font-medium",
  muted: "text-muted-foreground",
};

type SortKey = "name" | "health" | "updated";

// "any" | "has:<platform>" | "missing:<platform>"
function matchesPlatform(client: ClientListItem, filter: string) {
  if (filter === "any") return true;
  const [mode, platform] = filter.split(":");
  const has = client.accounts.some((a) => a.platform === platform);
  return mode === "has" ? has : !has;
}

export function ClientsList({ clients }: { clients: ClientListItem[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [platform, setPlatform] = useState("any");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "name", dir: "asc" });
  const now = useMemo(() => new Date(), []);
  // Ticked rows for the bulk action bar. Kept by id so it survives
  // re-sorting, filtering and a refresh after an action.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  function toggleSort(key: SortKey) {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }

  const counts = useMemo(
    () => {
      const live = clients.filter((c) => !c.archived);
      return {
        all: live.length,
        attention: live.filter(needsAttention).length,
        unchecked: live.filter(hasUnchecked).length,
        none: live.filter((c) => c.accounts.length === 0).length,
        hidden: live.filter((c) => !c.showOnDashboard).length,
        paused: live.filter((c) => !c.active).length,
        archived: clients.length - live.length,
      };
    },
    [clients],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = clients.filter(
      (c) => (!q || c.name.toLowerCase().includes(q)) && matchesStatus(c, status) && matchesPlatform(c, platform),
    );
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      if (sort.key === "health") {
        const diff = healthOf(a).rank - healthOf(b).rank;
        if (diff !== 0) return diff * factor;
      } else if (sort.key === "updated") {
        // "asc" = most recently updated first; never-updated last.
        const at = a.lastUpdatedAt?.getTime() ?? -Infinity;
        const bt = b.lastUpdatedAt?.getTime() ?? -Infinity;
        if (at !== bt) return (bt - at) * factor;
      }
      return a.name.localeCompare(b.name) * (sort.key === "name" ? factor : 1);
    });
  }, [clients, query, status, platform, sort]);

  const filtersActive = query.trim() !== "" || status !== "all" || platform !== "any";

  const selectedClients = clients.filter((c) => selectedIds.has(c.id));
  const allShownSelected = filtered.length > 0 && filtered.every((c) => selectedIds.has(c.id));
  const someShownSelected = filtered.some((c) => selectedIds.has(c.id));
  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAllShown() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allShownSelected) for (const c of filtered) next.delete(c.id);
      else for (const c of filtered) next.add(c.id);
      return next;
    });
  }

  return (
    <TooltipProvider>
      {/* Room at the bottom so the floating bulk bar never covers the last rows. */}
      <div className={cn("flex flex-col gap-3", selectedIds.size > 0 && "pb-20")}>
        {clients.length > 0 && (
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <SegmentedFilter
              ariaLabel="Filter by status"
              value={status}
              onChange={setStatus}
              options={STATUS_FILTERS.filter(
                // Only shown once something is in them, so the bar stays short.
                (f) =>
                  !["archived", "hidden"].includes(f.value) ||
                  counts[f.value] > 0 ||
                  status === f.value,
              ).map((f) => ({ ...f, count: counts[f.value], alert: f.value === "attention" }))}
            />

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger className="w-full bg-card data-[size=default]:h-9 sm:w-48" aria-label="Filter by platform">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">Any platform</SelectItem>
                  {PLATFORM_ORDER.map((p) => (
                    <SelectItem key={`has:${p}`} value={`has:${p}`}>
                      Has {PLATFORM_LABELS[p]}
                    </SelectItem>
                  ))}
                  {PLATFORM_ORDER.map((p) => (
                    <SelectItem key={`missing:${p}`} value={`missing:${p}`}>
                      Missing {PLATFORM_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative w-full sm:w-60">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search clients…"
                  className="h-9 bg-card pl-8"
                  aria-label="Search clients"
                />
              </div>
            </div>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-border bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10 pr-0">
                  <input
                    type="checkbox"
                    className="size-4 cursor-pointer accent-primary align-middle"
                    checked={allShownSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someShownSelected && !allShownSelected;
                    }}
                    onChange={toggleAllShown}
                    aria-label="Select all clients shown"
                    disabled={filtered.length === 0}
                  />
                </TableHead>
                <SortHead label="Client" sortKey="name" sort={sort} onSort={toggleSort} className="w-[24%]" />
                <TableHead>Accounts</TableHead>
                <TableHead className="w-36">Shows on</TableHead>
                <SortHead label="Health" sortKey="health" sort={sort} onSort={toggleSort} className="w-36" />
                <SortHead label="Updated" sortKey="updated" sort={sort} onSort={toggleSort} className="w-28" />
                <TableHead className="w-1 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((client) => (
                <ClientRow
                  key={client.id}
                  client={client}
                  now={now}
                  onOpen={() => router.push(`/settings/clients/${client.id}`)}
                  onEditAccounts={() => setEditing({ id: client.id, name: client.name })}
                  selected={selectedIds.has(client.id)}
                  onToggleSelected={() => toggleSelected(client.id)}
                />
              ))}
              {clients.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    No clients yet — click &ldquo;Add client&rdquo; to add your first one.
                  </TableCell>
                </TableRow>
              )}
              {clients.length > 0 && filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    No clients match these filters.{" "}
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => {
                        setQuery("");
                        setStatus("all");
                        setPlatform("any");
                      }}
                    >
                      Clear filters
                    </button>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {filtersActive ? `Showing ${filtered.length} of ${counts.all} clients` : `${counts.all} clients`} ·
            click a client to open it, or Accounts to edit its accounts right here
          </span>
          <span className="flex flex-wrap items-center gap-3">
            {LEGEND.map((state) => (
              <Chip key={state} state={state}>
                {STATE_STYLE[state].label}
              </Chip>
            ))}
          </span>
        </div>
      </div>
      <QuickAccountsSheet client={editing} onClose={() => setEditing(null)} />
      <ClientsBulkBar
        selected={selectedClients}
        totalShown={filtered.length}
        onSelectAllShown={() => setSelectedIds((prev) => new Set([...prev, ...filtered.map((c) => c.id)]))}
        onClear={() => setSelectedIds(new Set())}
      />
    </TooltipProvider>
  );
}

function AccountBadges({ accounts, excluded }: { accounts: ClientAccount[]; excluded: Platform[] }) {
  const byPlatform = new Map<Platform, ClientAccount>();
  for (const account of accounts) byPlatform.set(account.platform, account);
  return (
    <div className="flex max-w-[22rem] flex-wrap gap-1">
      {/* A platform marked "Not used" (and with nothing connected) isn't
          shown at all — grey is only for ones still to connect. */}
      {PLATFORM_ORDER.filter((platform) => byPlatform.has(platform) || !excluded.includes(platform)).map((platform) => {
        const account = byPlatform.get(platform);
        const state: AccountState = account ? accountState(account) : "missing";
        const style = STATE_STYLE[state];
        return (
          <Tooltip key={platform}>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <Chip state={state}>{SHORT_LABEL[platform]}</Chip>
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-72 text-pretty">
              <span className="font-medium">{PLATFORM_LABELS[platform]}:</span> {style.label}
              {state === "broken" && account?.lastError ? ` — ${friendlyError(account.lastError).summary}` : ""}
              {state === "missing" ? " — click to connect it" : ""}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

function SortHead({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: SortKey;
  sort: { key: SortKey; dir: "asc" | "desc" };
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Icon = sort.dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <TableHead className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}
      >
        {label}
        {active && <Icon className="size-3" aria-hidden />}
      </button>
    </TableHead>
  );
}

function ClientRow({
  client,
  now,
  onOpen,
  onEditAccounts,
  selected,
  onToggleSelected,
}: {
  client: ClientListItem;
  now: Date;
  onOpen: () => void;
  onEditAccounts: () => void;
  selected: boolean;
  onToggleSelected: () => void;
}) {
  const router = useRouter();
  const [checking, startChecking] = useTransition();
  const [toggling, startToggling] = useTransition();
  const health = healthOf(client);

  function check() {
    startChecking(async () => {
      const results = await verifyAllMappings(client.id);
      router.refresh();
      const failed = results.filter((r) => r.result.status === "error").length;
      if (results.length === 0) {
        toast({ variant: "default", title: `${client.name} has no accounts to check` });
      } else if (failed === 0) {
        toast({ variant: "success", title: `${client.name}: all ${results.length} accounts working` });
      } else {
        toast({
          variant: "error",
          title: `${client.name}: ${failed} of ${results.length} not working`,
          description: "Open the client to see why.",
        });
      }
    });
  }

  function restore() {
    startToggling(async () => {
      await unarchiveClient(client.id);
      router.refresh();
      toast({ variant: "success", title: `${client.name} restored`, description: "Numbers will be collected again from the next update." });
    });
  }

  function togglePaused() {
    if (
      client.active &&
      !window.confirm(`Pause ${client.name}? We'll stop collecting new numbers for them, but keep everything collected so far.`)
    ) {
      return;
    }
    startToggling(async () => {
      if (client.active) await deactivateClient(client.id);
      else await reactivateClient(client.id);
      router.refresh();
      toast({ variant: "success", title: client.active ? `${client.name} paused` : `${client.name} resumed` });
    });
  }

  const used = client.accounts.filter((a) => a.active);
  const workingCount = used.filter((a) => accountState(a) === "working").length;
  const initials =
    client.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "?";

  return (
    <TableRow
      className={cn("group/row cursor-pointer", selected && "bg-primary/5 hover:bg-primary/10")}
      onClick={onOpen}
    >
      <TableCell className="w-10 py-2.5 pr-0" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          className="size-4 cursor-pointer accent-primary align-middle"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={`Select ${client.name}`}
        />
      </TableCell>
      <TableCell className="py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold",
              client.active ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
            )}
            aria-hidden
          >
            {initials}
          </span>
          <div className="flex min-w-0 flex-col">
            <Link
              href={`/settings/clients/${client.id}`}
              onClick={(e) => e.stopPropagation()}
              className="truncate font-medium text-foreground hover:underline"
              title={client.name}
            >
              {client.name}
            </Link>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">{client.timezone.replace(/_/g, " ")}</span>
              {client.archived ? (
                <span className="rounded bg-muted px-1.5 text-[10px] font-medium uppercase">Archived</span>
              ) : (
                !client.active && <span className="rounded bg-warning/15 px-1.5 text-[10px] font-medium text-warning uppercase">Paused</span>
              )}
            </span>
          </div>
        </div>
      </TableCell>
      <TableCell
        className={cn("py-2.5", !client.active && "opacity-60")}
        onClick={(e) => {
          // The chips open the accounts panel rather than the full page.
          e.stopPropagation();
          onEditAccounts();
        }}
        title="Edit accounts"
      >
        <AccountBadges accounts={client.accounts} excluded={client.excludedPlatforms} />
      </TableCell>
      <TableCell className="py-2.5" onClick={(e) => e.stopPropagation()}>
        <ClientVisibilityChips
          clientId={client.id}
          clientName={client.name}
          showOnDashboard={client.showOnDashboard}
          disabled={client.archived}
        />
      </TableCell>
      <TableCell className="py-2.5">
        <div className="flex flex-col">
          <span className={cn("text-sm", HEALTH_TONE[health.tone])}>{health.label}</span>
          {client.active && used.length > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {workingCount} of {used.length} working
            </span>
          )}
        </div>
      </TableCell>
      <TableCell className="py-2.5 text-sm whitespace-nowrap text-muted-foreground">
        {client.lastUpdatedAt ? formatRelativeTime(client.lastUpdatedAt, now) : "Never"}
      </TableCell>
      <TableCell className="py-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-1">
          {client.archived ? (
            <Button type="button" size="sm" variant="outline" disabled={toggling} onClick={restore}>
              <ArchiveRestoreIcon className="size-3.5" aria-hidden />
              Restore
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={onEditAccounts}>
              <PlugIcon className="size-3.5" aria-hidden />
              Accounts
            </Button>
          )}
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`More actions for ${client.name}`}>
                <MoreHorizontalIcon className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-48 p-1">
              <Link
                href={`/settings/clients/${client.id}`}
                className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm hover:bg-muted"
              >
                <ExternalLinkIcon className="size-3.5 text-muted-foreground" />
                Open client page
              </Link>
              {client.active && client.accounts.length > 0 && (
                <button
                  type="button"
                  disabled={checking}
                  onClick={check}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60"
                >
                  <CheckCheckIcon className="size-3.5 text-muted-foreground" />
                  {checking ? "Checking…" : "Check accounts"}
                </button>
              )}
              {!client.archived && (
                <button
                  type="button"
                  disabled={toggling}
                  onClick={togglePaused}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60"
                >
                  {client.active ? (
                    <PauseIcon className="size-3.5 text-muted-foreground" />
                  ) : (
                    <PlayIcon className="size-3.5 text-muted-foreground" />
                  )}
                  {client.active ? "Pause updates" : "Resume updates"}
                </button>
              )}
            </PopoverContent>
          </Popover>
        </div>
      </TableCell>
    </TableRow>
  );
}
