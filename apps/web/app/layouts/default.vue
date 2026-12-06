<script setup lang="ts">
const { data: authData } = await useAuthUser();
const route = useRoute();

const { locale } = useAppLocale();
useHead({ htmlAttrs: { lang: locale } });
/** The shell's own copy (page copy is migrated page by page); French is the reference. */
const NAV_EN: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/upload": "Upload",
  "/draft": "Live Draft",
  "/matches": "Match history",
  "/heroes": "Heroes",
  "/maps": "Maps",
  "/talents": "Talents",
  "/players": "Players",
  "/analysis": "Diagnostic",
  "/progress": "Progress",
  "/session": "Session recap",
  "/objectifs": "Goals",
  "/friends": "Friends",
  "/settings": "Settings",
  "/admin": "Admin",
};
const navLabel = (item: { to: string; label: string }) => (locale.value === "en" ? (NAV_EN[item.to] ?? item.label) : item.label);
const shell = computed(() =>
  locale.value === "en"
    ? { palette: "Open the command palette", search: "Search", logout: "Log out", collapse: "Collapse the menu", expand: "Expand the menu", reduce: "Collapse" }
    : { palette: "Ouvrir la palette de commandes", search: "Rechercher", logout: "Se déconnecter", collapse: "Réduire le menu", expand: "Déplier le menu", reduce: "Réduire" },
);

const sidebarExpanded = ref(false);
const engagement = useEngagementStore();
useEngagementWatchers();

interface NavItem {
  to: string;
  label: string;
  icon: string;
  featured?: boolean;
}

const isAdmin = computed(() => authData.value?.user?.role === "admin");

// The palette is mounted once here; its header button and its Ctrl+K shortcut
// both go through the same module-level state (see useCommandPalette).
const { open: openCommandPalette } = useCommandPalette();

// Logical order for the desktop sidebar (home first, settings last). Admin
// (when applicable) is appended last of all -- a rare, power-user-only
// entry, kept out of the fixed mobile bottom bar below.
const navItems = computed<NavItem[]>(() => [
  { to: "/dashboard", label: "Dashboard", icon: "i-heroicons-squares-2x2", featured: true },
  { to: "/upload", label: "Upload", icon: "i-heroicons-cloud-arrow-up" },
  { to: "/draft", label: "Live Draft", icon: "i-heroicons-bolt" },
  { to: "/matches", label: "Historique", icon: "i-heroicons-clock" },
  { to: "/heroes", label: "Héros", icon: "i-heroicons-fire" },
  { to: "/maps", label: "Cartes", icon: "i-heroicons-map" },
  { to: "/talents", label: "Talents", icon: "i-heroicons-sparkles" },
  { to: "/players", label: "Joueurs", icon: "i-heroicons-user-group" },
  { to: "/analysis", label: "Diagnostic", icon: "i-heroicons-chart-bar" },
  { to: "/progress", label: "Progression", icon: "i-heroicons-arrow-trending-up" },
  { to: "/session", label: "Récap session", icon: "i-heroicons-clipboard-document-list" },
  { to: "/objectifs", label: "Objectifs", icon: "i-heroicons-flag" },
  { to: "/friends", label: "Amis", icon: "i-heroicons-users" },
  { to: "/settings", label: "Paramètres", icon: "i-heroicons-cog-6-tooth" },
  ...(isAdmin.value ? [{ to: "/admin", label: "Admin", icon: "i-heroicons-shield-check" }] : []),
]);

// The mobile app bar only has room for 2 links on each side of the central
// Dashboard button -- every other page (Upload, Cartes, Talents, Joueurs,
// Diagnostic, Paramètres, Admin) is reachable from the Dashboard's nav cards
// instead. These are the four kept visible at all times.
const mobileNavLeft: NavItem[] = [
  { to: "/draft", label: "Live Draft", icon: "i-heroicons-bolt" },
  { to: "/friends", label: "Amis", icon: "i-heroicons-users" },
];
const mobileNavRight: NavItem[] = [
  { to: "/matches", label: "Historique", icon: "i-heroicons-clock" },
  { to: "/heroes", label: "Héros", icon: "i-heroicons-fire" },
];
const mobileDashboardItem: NavItem = {
  to: "/dashboard",
  label: "Dashboard",
  icon: "i-heroicons-squares-2x2",
  featured: true,
};

function isActive(to: string) {
  return route.path === to || route.path.startsWith(`${to}/`);
}

const { snapshot: draftSnapshot } = useDraftStream();
const isLiveDraftAlertVisible = computed(
  () => !isDraftSnapshotEmpty(draftSnapshot.value) && !isActive("/draft"),
);

/** Nav chip config per item: a numeric badge for Historique/Amis, an alert dot for Live Draft. */
function navChip(item: NavItem): { show: boolean; text?: string } | null {
  if (item.to === "/matches") {
    const count = engagement.newMatchesSinceVisit;
    return { show: count > 0, text: count > 99 ? "99+" : String(count) };
  }
  if (item.to === "/friends") {
    const count = engagement.pendingFriendRequestCount;
    return { show: count > 0, text: count > 99 ? "99+" : String(count) };
  }
  if (item.to === "/draft") {
    return { show: isLiveDraftAlertVisible.value };
  }
  return null;
}

async function handleLogout() {
  await logout();
  await navigateTo("/");
}
</script>

<template>
  <div class="flex min-h-screen flex-col bg-background text-foreground font-body">
    <header
      class="sticky top-0 z-40 flex items-center justify-between border-b border-border bg-surface/95 px-4 py-3 backdrop-blur sm:px-6"
    >
      <NuxtLink to="/dashboard" class="flex shrink-0 items-center gap-2.5">
        <img src="/favicon.svg" alt="" width="32" height="32" class="h-8 w-8">
        <span class="hidden font-heading text-lg font-semibold tracking-tight sm:inline">HotS Analytics</span>
      </NuxtLink>

      <UiGameModeFilter class="min-w-0 flex-1 justify-center px-2" />

      <div class="flex shrink-0 items-center gap-2 sm:gap-3">
        <button
          type="button"
          class="hidden items-center gap-1.5 rounded-md border border-border px-2 py-1.5 text-xs text-muted transition-colors hover:text-foreground md:flex"
          :aria-label="shell.palette"
          @click="openCommandPalette"
        >
          <UIcon name="i-heroicons-magnifying-glass" class="h-4 w-4" />
          <span>{{ shell.search }}</span>
          <kbd class="rounded border border-border px-1 text-[10px]">Ctrl K</kbd>
        </button>
        <template v-if="authData?.user">
          <UiAccountSwitcher />
        </template>
        <UiLocaleSwitcher />
        <div class="hidden md:block">
          <UiThemeSwitcher />
        </div>
        <template v-if="authData?.user">
          <NuxtLink
            to="/settings"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors"
            :class="isActive('/settings') ? 'text-brand' : 'text-muted hover:text-foreground'"
          >
            <img
              v-if="authData.user.avatarUrl"
              :src="authData.user.avatarUrl"
              :alt="authData.user.displayName"
              class="h-6 w-6 rounded-full"
            >
            <UIcon v-else name="i-heroicons-user-circle" class="h-5 w-5" />
            <span class="hidden md:inline">{{ authData.user.displayName }}</span>
          </NuxtLink>
          <button
            type="button"
            class="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-muted transition-colors hover:text-danger"
            :title="shell.logout"
            @click="handleLogout"
          >
            <UIcon name="i-heroicons-arrow-right-on-rectangle" class="h-5 w-5" />
            <span class="hidden md:inline">{{ shell.logout }}</span>
          </button>
        </template>
      </div>
    </header>

    <div class="flex flex-1">
      <aside
        class="sticky top-[65px] hidden h-[calc(100vh-65px)] shrink-0 flex-col justify-between overflow-y-auto border-r border-border bg-surface py-4 transition-[width] duration-200 md:flex"
        :class="sidebarExpanded ? 'w-64 px-3' : 'w-[76px] px-2 lg:w-64 lg:px-3'"
      >
        <nav class="flex flex-col gap-1">
          <NuxtLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            :aria-current="isActive(item.to) ? 'page' : undefined"
            class="flex items-center gap-3 rounded-md py-2.5 text-sm transition-colors"
            :class="[
              sidebarExpanded ? 'justify-start px-3' : 'justify-center px-1 lg:justify-start lg:px-3',
              item.featured
                ? isActive(item.to)
                  ? 'bg-brand font-semibold text-white shadow-md shadow-brand/30'
                  : 'font-semibold text-foreground hover:bg-background'
                : isActive(item.to)
                  ? 'bg-brand/15 text-brand'
                  : 'text-muted hover:bg-background hover:text-foreground',
            ]"
          >
            <UChip
              v-if="navChip(item)"
              :show="navChip(item)!.show"
              :text="navChip(item)!.text"
              color="error"
              size="sm"
            >
              <UIcon :name="item.icon" class="h-5 w-5 shrink-0" />
            </UChip>
            <UIcon v-else :name="item.icon" class="h-5 w-5 shrink-0" />
            <span :class="sidebarExpanded ? 'inline' : 'hidden lg:inline'">{{ navLabel(item) }}</span>
          </NuxtLink>
        </nav>

        <button
          type="button"
          class="hidden items-center justify-center gap-2 rounded-md border border-border py-2 text-xs text-muted transition-colors hover:text-foreground md:flex lg:hidden"
          :aria-label="sidebarExpanded ? shell.collapse : shell.expand"
          @click="sidebarExpanded = !sidebarExpanded"
        >
          <UIcon
            :name="sidebarExpanded ? 'i-heroicons-chevron-double-left' : 'i-heroicons-chevron-double-right'"
            class="h-4 w-4"
          />
          <span v-if="sidebarExpanded">{{ shell.reduce }}</span>
        </button>
      </aside>

      <!-- `min-w-0` is what keeps a page-wide overflow contained: without it this
      flex item's automatic minimum width is its widest descendant (a table, a
      chart canvas), so it refuses to shrink and the right-hand side of the page
      is silently clipped by `html { overflow-x: hidden }` instead. -->
      <main class="min-w-0 flex-1 p-4 pb-24 sm:p-6 md:pb-6 lg:p-8">
        <!-- Keyed on the language: pages build part of their copy in setup (column labels, option lists), so a switch re-runs it. -->
        <div :key="locale" class="contents">
          <slot />
        </div>
      </main>
    </div>

    <nav
      class="fixed inset-x-0 bottom-0 z-40 flex items-stretch justify-around border-t border-border bg-surface/95 backdrop-blur md:hidden"
      style="padding-bottom: env(safe-area-inset-bottom)"
    >
      <div v-for="item in mobileNavLeft" :key="item.to" class="flex flex-1">
        <NuxtLink
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          class="flex flex-1 flex-col items-center justify-center gap-1 py-2 text-[11px] transition-colors"
          :class="isActive(item.to) ? 'text-brand' : 'text-muted'"
        >
          <UChip
            v-if="navChip(item)"
            :show="navChip(item)!.show"
            :text="navChip(item)!.text"
            color="error"
            size="sm"
          >
            <UIcon :name="item.icon" class="h-5 w-5" />
          </UChip>
          <UIcon v-else :name="item.icon" class="h-5 w-5" />
          <span v-if="isActive(item.to)" class="truncate px-0.5">{{ navLabel(item) }}</span>
        </NuxtLink>
      </div>

      <div class="flex flex-1">
        <NuxtLink
          :to="mobileDashboardItem.to"
          :aria-current="isActive(mobileDashboardItem.to) ? 'page' : undefined"
          class="flex flex-1 flex-col items-center justify-center gap-1 py-2 text-[11px] text-foreground transition-colors"
        >
          <span
            class="-mt-7 flex h-12 w-12 items-center justify-center rounded-full bg-brand text-white shadow-lg shadow-brand/40 ring-4 ring-background transition-transform"
            :class="isActive(mobileDashboardItem.to) ? 'scale-105' : ''"
          >
            <UIcon :name="mobileDashboardItem.icon" class="h-6 w-6" />
          </span>
          <span v-if="isActive(mobileDashboardItem.to)" class="truncate px-0.5 font-medium">{{ navLabel(mobileDashboardItem) }}</span>
        </NuxtLink>
      </div>

      <div v-for="item in mobileNavRight" :key="item.to" class="flex flex-1">
        <NuxtLink
          :to="item.to"
          :aria-current="isActive(item.to) ? 'page' : undefined"
          class="flex flex-1 flex-col items-center justify-center gap-1 py-2 text-[11px] transition-colors"
          :class="isActive(item.to) ? 'text-brand' : 'text-muted'"
        >
          <UChip
            v-if="navChip(item)"
            :show="navChip(item)!.show"
            :text="navChip(item)!.text"
            color="error"
            size="sm"
          >
            <UIcon :name="item.icon" class="h-5 w-5" />
          </UChip>
          <UIcon v-else :name="item.icon" class="h-5 w-5" />
          <span v-if="isActive(item.to)" class="truncate px-0.5">{{ navLabel(item) }}</span>
        </NuxtLink>
      </div>
    </nav>

    <UiCommandPalette :pages="navItems.map((item) => ({ ...item, label: navLabel(item) }))" />
  </div>
</template>
