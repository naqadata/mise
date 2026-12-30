import AsyncStorage from '@react-native-async-storage/async-storage';
import { BottomSheet, RNHostView } from '@expo/ui';
import { useFocusEffect, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import Animated, { FadeInDown, FadeOutUp, ReduceMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppState, Page } from '../../components/AppState';
import { useCookbookCache } from '../../cookbook/CookbookCacheProvider';
import { useFavorites } from '../../cookbook/FavoritesProvider';
import { RecipeCard } from '../../cookbook/RecipeCard';
import { checkCookbookHealth, type Category, type RecipeRecord, type RecipeSearchResult } from '../../cookbook/cookbookApi';
import { searchRecipesWithOfflineFallback } from '../../cookbook/offlineCookbookRepository';
import { useSettings } from '../../settings/SettingsProvider';

type LibrarySection = 'all' | 'favorites' | 'recent';
type LibraryView = 'grid' | 'list';
type SortOrder = 'relevance' | 'name' | 'added' | 'modified' | 'time';
const LIBRARY_VIEW_KEY = 'mise.libraryView';
const PAGE_SIZE = 30;

const SearchAnimatedView = Animated?.View ?? View;

function parseView(value: string | null): LibraryView { return value === 'list' ? 'list' : 'grid'; }

function ToolbarIcon({ name, color }: { name: 'grid' | 'list' | 'search' | 'filters'; color: string }) {
  if (name === 'search') return <View accessible={false} style={{ width: 21, height: 21 }}><View style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: color }} /><View style={{ position: 'absolute', width: 9, height: 2, backgroundColor: color, left: 12, top: 15, transform: [{ rotate: '45deg' }] }} /></View>;
  if (name === 'grid') return <View accessible={false} style={{ width: 20, height: 20, flexDirection: 'row', flexWrap: 'wrap', gap: 3 }}>{[0, 1, 2, 3].map((i) => <View key={i} style={{ width: 8, height: 8, borderWidth: 2, borderColor: color, borderRadius: 1 }} />)}</View>;
  return <View accessible={false} style={{ width: 21, height: 20, justifyContent: 'space-around' }}>{[0, 1, 2].map((i) => <View key={i} style={{ height: 2, backgroundColor: color, borderRadius: 1 }}><View style={{ position: 'absolute', top: -2, left: name === 'filters' ? [5, 14, 8][i] : 0, width: name === 'filters' ? 3 : 2, height: 6, backgroundColor: color }} /></View>)}</View>;
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { colors } = useSettings();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, { backgroundColor: selected ? colors.action : colors.surface, borderColor: selected ? colors.action : colors.divider, opacity: pressed ? 0.78 : 1 }]}
    >
      <Text style={{ color: selected ? colors.onAction : colors.ink, fontSize: 14, fontWeight: selected ? '700' : '500' }}>{label}</Text>
    </Pressable>
  );
}

function FilterChips({ label, items, selected, onSelect }: { label: string; items: Array<{ value: string; label: string }>; selected: string; onSelect: (value: string) => void }) {
  const { colors } = useSettings();
  return (
    <View style={styles.filterGroup}>
      <Text style={[styles.filterLabel, { color: colors.ink }]}>{label}</Text>
      <View style={styles.chips}>{items.map((item) => <Chip key={item.value || 'all'} label={item.label} selected={selected === item.value} onPress={() => onSelect(item.value)} />)}</View>
    </View>
  );
}

export default function LibraryScreen() {
  const { colors } = useSettings();
  const insets = useSafeAreaInsets();
  const favorites = useFavorites();
  const cookbookCache = useCookbookCache();
  const [section, setSection] = useState<LibrarySection>('all');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const searchPosition = useRef(0);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [maxMinutes, setMaxMinutes] = useState('');
  const [sort, setSort] = useState<SortOrder>('relevance');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useState<LibraryView>('grid');
  const [result, setResult] = useState<RecipeSearchResult | null>(null);
  const [recipes, setRecipes] = useState<RecipeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const [connection, setConnection] = useState<'checking' | 'connected' | 'unavailable'>('checking');
  const favoriteIdsKey = favorites.favoriteIds.join(',');
  const searchGeneration = useRef(0);
  const pageRequest = useRef<AbortController | null>(null);
  const loadedCount = useRef(0);
  const scrollOffset = useRef(0);
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const hasBlurred = useRef(false);
  const consumedReturnRefresh = useRef(0);
  const [returnRefresh, setReturnRefresh] = useState(0);

  useEffect(() => {
    if (!searchOpen) return;
    const timer = setTimeout(() => searchRef.current?.focus(), 100);
    return () => clearTimeout(timer);
  }, [searchOpen]);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(LIBRARY_VIEW_KEY).then((stored) => {
      if (active) setView(parseView(stored));
    }).catch(() => {
      if (active) setView('grid');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const refreshConnection = useCallback(async () => {
    setConnection('checking');
    try {
      await checkCookbookHealth();
      setConnection('connected');
      void cookbookCache.refresh();
    } catch {
      setConnection('unavailable');
      void cookbookCache.refresh();
    }
  }, [cookbookCache.refresh]);

  useFocusEffect(useCallback(() => {
    let active = true;
    const controller = new AbortController();
    setConnection('checking');
    void checkCookbookHealth(controller.signal).then(() => {
      if (active) setConnection('connected');
    }).catch(() => {
      if (active) setConnection('unavailable');
    });
    return () => { active = false; controller.abort(); };
  }, []));

  useFocusEffect(useCallback(() => {
    if (hasBlurred.current) setReturnRefresh((value) => value + 1);
    return () => { hasBlurred.current = true; };
  }, []));

  const favoriteIds = useMemo(() => favorites.favoriteIds, [favoriteIdsKey]);
  const activeFilterCount = Number(Boolean(category)) + Number(Boolean(tag)) + Number(Boolean(maxMinutes)) + Number(section === 'all' && favoritesOnly);
  const searchIdentity = JSON.stringify([category, debouncedQuery, favoriteIdsKey, favorites.loadError, favorites.ready, favoritesOnly, maxMinutes, retryCount, section, sort, tag]);
  const [previousSearch, setPreviousSearch] = useState({ identity: searchIdentity, returnRefresh });
  if (previousSearch.identity !== searchIdentity || previousSearch.returnRefresh !== returnRefresh) {
    const changedFilters = previousSearch.identity !== searchIdentity;
    setPreviousSearch({ identity: searchIdentity, returnRefresh });
    setLoading(!(section === 'favorites' && favorites.loadError));
    setLoadingMore(false);
    setError('');
    if (changedFilters || section === 'favorites' && (!favorites.ready || favorites.loadError)) {
      setRecipes([]);
      setResult(null);
    }
  }
  useEffect(() => {
    const generation = ++searchGeneration.current;
    pageRequest.current?.abort();
    pageRequest.current = null;
    const controller = new AbortController();
    const refreshAllLoadedPages = returnRefresh > consumedReturnRefresh.current;
    if (refreshAllLoadedPages) consumedReturnRefresh.current = returnRefresh;
    const pagesToRefresh = refreshAllLoadedPages ? Math.max(1, Math.ceil(loadedCount.current / PAGE_SIZE)) : 1;
    if (section === 'favorites' && !favorites.ready) {
      return () => { controller.abort(); };
    }
    if (section === 'favorites' && favorites.loadError) {
      return () => { controller.abort(); };
    }
    let active = true;
    const inFavorites = section === 'favorites';
    if (!refreshAllLoadedPages) {
      loadedCount.current = 0;
    }
    void (async () => {
      try {
        const items: RecipeRecord[] = [];
        let firstResult: RecipeSearchResult | null = null;
        for (let page = 0; page < pagesToRefresh; page += 1) {
          if (page > 0 && firstResult && items.length >= firstResult.total) break;
          const response = await searchRecipesWithOfflineFallback({
            query: debouncedQuery,
            category: category || null,
            tag: tag || null,
            max_total_seconds: maxMinutes ? Number(maxMinutes) * 60 : null,
            sort: section === 'recent' ? 'added' : sort,
            favorites_only: inFavorites || (section === 'all' && favoritesOnly),
            favorite_ids: inFavorites || (section === 'all' && favoritesOnly) ? favoriteIds : [],
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          }, controller.signal);
          if (!active || generation !== searchGeneration.current) return;
          if (!firstResult) firstResult = response;
          items.push(...response.items);
          if (!response.items.length) break;
        }
        if (!active || generation !== searchGeneration.current || !firstResult) return;
        loadedCount.current = items.length;
        setRecipes(items);
        setResult({ ...firstResult, items });
        setError('');
        if (refreshAllLoadedPages) requestAnimationFrame(() => scrollViewRef.current?.scrollTo({ y: scrollOffset.current, animated: false }));
      } catch (reason: unknown) {
        if (active && generation === searchGeneration.current && !(reason instanceof Error && reason.name === 'AbortError')) {
          setError(reason instanceof Error ? reason.message : 'Your recipes could not be loaded.');
        }
      } finally {
        if (active && generation === searchGeneration.current) setLoading(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
      pageRequest.current?.abort();
      if (generation === searchGeneration.current) searchGeneration.current += 1;
    };
  }, [category, debouncedQuery, favoriteIds, favorites.loadError, favorites.ready, favoritesOnly, maxMinutes, retryCount, returnRefresh, section, sort, tag]);

  const changeView = useCallback((next: LibraryView) => {
    setView(next);
    void AsyncStorage.setItem(LIBRARY_VIEW_KEY, next).catch(() => undefined);
  }, []);

  const loadMore = useCallback(async () => {
    if (!result || loading || loadingMore || query.trim() !== debouncedQuery || recipes.length >= result.total) return;
    const generation = searchGeneration.current;
    pageRequest.current?.abort();
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    try {
      const response = await searchRecipesWithOfflineFallback({
        query: debouncedQuery,
        category: category || null,
        tag: tag || null,
        max_total_seconds: maxMinutes ? Number(maxMinutes) * 60 : null,
        sort: section === 'recent' ? 'added' : sort,
        favorites_only: section === 'favorites' || (section === 'all' && favoritesOnly),
        favorite_ids: section === 'favorites' || (section === 'all' && favoritesOnly) ? favoriteIds : [],
        limit: PAGE_SIZE,
        offset: recipes.length,
      }, controller.signal);
      if (generation !== searchGeneration.current || pageRequest.current !== controller) return;
      loadedCount.current = recipes.length + response.items.length;
      setRecipes((current) => [...current, ...response.items]);
      setResult((current) => current ? { ...current, ...response, items: current.items } : response);
    } catch (reason) {
      if (generation === searchGeneration.current && pageRequest.current === controller && !(reason instanceof Error && reason.name === 'AbortError')) {
        setError(reason instanceof Error ? reason.message : 'More recipes could not be loaded. Try again.');
      }
    } finally {
      if (generation === searchGeneration.current && pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [category, debouncedQuery, favoriteIds, favoritesOnly, loading, loadingMore, maxMinutes, query, recipes.length, result, section, sort, tag]);

  const sortOptions: Array<{ value: SortOrder; label: string }> = [
    { value: 'relevance', label: 'Best match' }, { value: 'name', label: 'Name' },
    { value: 'added', label: 'Recently added' }, { value: 'modified', label: 'Recently updated' }, { value: 'time', label: 'Shortest time' },
  ];
  const categoryOptions: Category[] = result?.categories ?? [];
  const tagOptions: Category[] = result?.tags ?? [];
  const noResultsTitle = section === 'favorites' ? 'No favorites yet' : query || category || tag || maxMinutes ? 'No recipes match' : 'No recipes yet';
  const noResultsDescription = section === 'favorites'
    ? 'Mark a recipe as a favorite to find it here.'
    : query || category || tag || maxMinutes
      ? 'Try clearing a search or filter to see more recipes.'
      : 'Recipes saved in your private cookbook will appear here.';
  const resultsPending = loading || query.trim() !== debouncedQuery;
  const resultCountLabel = resultsPending ? 'Updating recipe count…' : error || (section === 'favorites' && favorites.loadError) ? 'Recipe count unavailable' : `${result?.total ?? 0} ${(result?.total ?? 0) === 1 ? 'recipe' : 'recipes'}`;

  const resetFilters = () => {
    setCategory('');
    setTag('');
    setMaxMinutes('');
    setFavoritesOnly(false);
    setSort('relevance');
  };

  return (
    <Page title="Cookbook" description="Your recipes, ready for the kitchen." scrollViewRef={scrollViewRef} onScroll={(event) => { scrollOffset.current = event.nativeEvent.contentOffset.y; }}>
      {connection === 'checking' && <View style={styles.connection}><ActivityIndicator size="small" color={colors.action} /><Text style={{ color: colors.muted }}>Checking cookbook service…</Text></View>}
      {connection === 'connected' && <Text accessibilityRole="summary" style={[styles.connectionText, { color: colors.muted }]}>{cookbookCache.snapshot ? `Offline copy ready · refreshed ${new Date(cookbookCache.snapshot.refreshedAt).toLocaleString()}` : 'Connected to your cookbook service'}</Text>}
      {connection === 'unavailable' && cookbookCache.snapshot && <AppState kind="disconnected" title="Offline cookbook" description={`${cookbookCache.snapshot.records.length} recipes are saved on this device. Last refreshed ${new Date(cookbookCache.snapshot.refreshedAt).toLocaleString()}.`} actionLabel={cookbookCache.refreshing ? 'Refreshing cookbook…' : 'Refresh offline copy'} onAction={() => { void cookbookCache.refresh(); }} />}
      {connection === 'unavailable' && !cookbookCache.snapshot && <AppState kind="disconnected" title="Cookbook service unavailable" description={cookbookCache.refreshing ? 'Preparing an offline copy while the cookbook service is reachable.' : 'No offline cookbook is available yet. Connect to the trusted LAN and refresh to save one.'} actionLabel={cookbookCache.refreshing ? undefined : 'Retry connection'} onAction={() => { void refreshConnection(); }} />}
      {cookbookCache.refreshError && cookbookCache.snapshot && <AppState kind="error" title="Offline copy was not refreshed" description={`${cookbookCache.refreshError} The previous complete copy is still available.`} actionLabel="Retry refresh" onAction={() => { void cookbookCache.refresh(); }} />}
      {cookbookCache.cacheError && <AppState kind="error" title="Offline copy could not be read" description={cookbookCache.cacheError} actionLabel="Refresh offline copy" onAction={() => { void cookbookCache.refresh(); }} />}

      <View accessibilityRole="tablist" accessibilityLabel="Recipe collections" style={styles.sections}>
        {([
          ['all', 'All recipes'], ['favorites', 'Favorites'], ['recent', 'Recently added'],
        ] as Array<[LibrarySection, string]>).map(([value, label]) => (
          <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: section === value }} onPress={() => setSection(value)} style={[styles.sectionButton, { borderBottomColor: section === value ? colors.action : colors.divider }]}>
            <Text style={{ color: section === value ? colors.action : colors.muted, fontWeight: section === value ? '700' : '500' }}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.compactToolbar}>
        <View style={styles.viewChoices}>
          {(['grid', 'list'] as const).map((choice) => <Pressable key={choice} accessibilityRole="button" accessibilityLabel={choice === 'grid' ? 'Grid' : 'List'} accessibilityState={{ selected: view === choice }} onPress={() => changeView(choice)} style={[styles.iconButton, { borderColor: view === choice ? colors.action : colors.divider, backgroundColor: view === choice ? colors.action : colors.surface }]}><ToolbarIcon name={choice} color={view === choice ? colors.onAction : colors.ink} /></Pressable>)}
        </View>
        <Text numberOfLines={1} style={[styles.compactCount, { color: colors.muted }]}>{loading ? 'Updating…' : result ? `${result.total} ${result.total === 1 ? 'recipe' : 'recipes'}` : ''}</Text>
        <View style={styles.viewChoices}>
          <Pressable accessibilityRole="button" accessibilityLabel={query ? 'Search, query active' : 'Search'} accessibilityState={{ expanded: searchOpen }} onPress={() => { if (searchOpen) { searchRef.current?.blur(); Keyboard.dismiss(); setSearchOpen(false); } else { setSearchOpen(true); } }} style={[styles.iconButton, { borderColor: searchOpen || query ? colors.action : colors.divider, backgroundColor: colors.surface }]}><ToolbarIcon name="search" color={colors.ink} />{Boolean(query) && <View style={[styles.activeDot, { backgroundColor: colors.action }]} />}</Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: filtersOpen }} accessibilityLabel={`Filters and sort, ${activeFilterCount} active filters`} onPress={() => setFiltersOpen(true)} style={[styles.iconButton, { borderColor: colors.divider, backgroundColor: colors.surface }]}><ToolbarIcon name="filters" color={colors.ink} />{activeFilterCount > 0 && <Text style={[styles.filterBadge, { color: colors.onAction, backgroundColor: colors.action }]}>{activeFilterCount}</Text>}</Pressable>
        </View>
      </View>
      {searchOpen && <SearchAnimatedView onLayout={(event) => { searchPosition.current = event.nativeEvent.layout.y; }} entering={FadeInDown?.duration(150).reduceMotion(ReduceMotion.System)} exiting={FadeOutUp?.duration(150).reduceMotion(ReduceMotion.System)} style={[styles.compactSearch, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
        <TextInput ref={searchRef} onFocus={() => { if (searchPosition.current > 400) scrollViewRef.current?.scrollTo({ y: Math.max(0, searchPosition.current - 120), animated: true }); }} accessibilityLabel="Search your recipes" placeholder="Search recipes…" placeholderTextColor={colors.muted} value={query} onChangeText={setQuery} returnKeyType="search" style={[styles.compactInput, { color: colors.ink }]} />
        {Boolean(query) && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => { setQuery(''); searchRef.current?.focus(); }} style={styles.clearSearch}><Text style={{ color: colors.ink, fontSize: 24 }}>×</Text></Pressable>}
      </SearchAnimatedView>}

      <BottomSheet isPresented={filtersOpen} onDismiss={() => setFiltersOpen(false)} snapPoints={['half', 'full']} contentPadding={0}>
        <RNHostView>
          <View accessibilityViewIsModal style={[styles.filtersSheetWrapper, { backgroundColor: colors.surface, paddingBottom: Math.max(insets.bottom, 12) }]}>
              <View style={styles.filtersHeader}>
                <Text accessibilityRole="header" style={[styles.filtersTitle, { color: colors.ink }]}>Filters & sort</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Close filters and sort" onPress={() => setFiltersOpen(false)} style={[styles.filtersClose, { borderColor: colors.divider }]}><Text style={{ color: colors.ink, fontSize: 24 }}>×</Text></Pressable>
              </View>
              <ScrollView style={styles.filtersScroll} contentContainerStyle={styles.filtersContent} keyboardShouldPersistTaps="handled">
                <FilterChips label="Category" selected={category} onSelect={setCategory} items={[{ value: '', label: 'All categories' }, ...categoryOptions.map((item) => ({ value: item.identity, label: `${item.label} (${item.count})` }))]} />
                {tagOptions.length > 0 && <FilterChips label="Tag" selected={tag} onSelect={setTag} items={[{ value: '', label: 'All tags' }, ...tagOptions.map((item) => ({ value: item.identity, label: `${item.label} (${item.count})` }))]} />}
                <FilterChips label="Total time" selected={maxMinutes} onSelect={setMaxMinutes} items={[{ value: '', label: 'Any time' }, { value: '30', label: '≤ 30 min' }, { value: '60', label: '≤ 60 min' }, { value: '120', label: '≤ 2 hr' }]} />
                {section !== 'recent' && <FilterChips label="Sort by" selected={sort} onSelect={(value) => setSort(value as SortOrder)} items={sortOptions} />}
                {section === 'all' && <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: favoritesOnly }} onPress={() => setFavoritesOnly((value) => !value)} style={styles.favoriteFilter}>
                  <Text style={{ color: colors.action, fontSize: 14, fontWeight: '600' }}>{favoritesOnly ? '☑' : '□'} Favorites only</Text>
                </Pressable>}
              </ScrollView>
              <View style={[styles.filtersFooter, { borderTopColor: colors.divider }]}>
                <Pressable accessibilityRole="button" onPress={resetFilters} style={[styles.resetButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '600' }}>Reset filters</Text></Pressable>
                <Text accessibilityLiveRegion="polite" style={[styles.filtersCount, { color: colors.muted }]}>{resultCountLabel}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={resultsPending || error ? resultCountLabel : `Show ${result?.total ?? 0} recipes`} disabled={resultsPending || Boolean(error) || (section === 'favorites' && Boolean(favorites.loadError))} onPress={() => setFiltersOpen(false)} style={[styles.showResults, { backgroundColor: colors.action, opacity: resultsPending || Boolean(error) ? 0.65 : 1 }]}>
                  <Text style={{ color: colors.onAction, fontWeight: '700' }}>{resultsPending ? 'Updating…' : error || (section === 'favorites' && favorites.loadError) ? 'Results unavailable' : `Show ${result?.total ?? 0} ${(result?.total ?? 0) === 1 ? 'recipe' : 'recipes'}`}</Text>
                </Pressable>
              </View>
          </View>
        </RNHostView>
      </BottomSheet>

      {(favorites.loadError || favorites.saveError) && <AppState
        kind="error"
        title={favorites.loadError ? 'Favorite choices could not be read' : 'Favorite choice could not be saved'}
        description={favorites.loadError ? 'Favorite changes are paused to protect saved choices. Retry loading before making changes.' : 'Your selection is still active for this session. Retry saving to keep it after restart.'}
        actionLabel={favorites.loadError ? 'Retry loading favorites' : 'Retry saving favorites'}
        onAction={favorites.loadError ? favorites.retryLoad : favorites.retrySave}
      />}


      {loading && recipes.length === 0 && <AppState kind="loading" title="Loading recipes" description="Searching your private cookbook." />}
      {error && recipes.length === 0 && <AppState kind="error" title="Recipes could not be loaded" description={error} actionLabel="Try again" onAction={() => setRetryCount((count) => count + 1)} />}
      {!loading && !error && !(section === 'favorites' && favorites.loadError) && recipes.length === 0 && <AppState kind="empty" title={noResultsTitle} description={noResultsDescription} />}
      {loading && recipes.length > 0 && <View style={styles.connection}><ActivityIndicator size="small" color={colors.action} /><Text style={{ color: colors.muted }}>Updating recipes…</Text></View>}
      {recipes.length > 0 && <View style={[styles.recipeGrid, view === 'list' && styles.recipeList]}>
        {recipes.map((record) => <RecipeCard
          key={record.id}
          record={record}
          view={view}
          favorite={favorites.isFavorite(record.id)}
          favoriteWritable={favorites.canWrite}
          onOpen={() => router.push({ pathname: '/recipe/[id]', params: { id: record.id } })}
          onToggleFavorite={() => favorites.toggleFavorite(record.id)}
        />)}
      </View>}
      {error && recipes.length > 0 && <AppState kind="error" title="More recipes could not be loaded" description={error} actionLabel="Try again" onAction={() => setRetryCount((count) => count + 1)} />}
      {result && recipes.length < result.total && <Pressable accessibilityRole="button" onPress={() => void loadMore()} disabled={loading || loadingMore || query.trim() !== debouncedQuery} style={[styles.loadMore, { backgroundColor: colors.action, opacity: loading || loadingMore || query.trim() !== debouncedQuery ? 0.7 : 1 }]}>
        {loadingMore && <ActivityIndicator color={colors.onAction} />}
        <Text style={{ color: colors.onAction, fontWeight: '700' }}>{loadingMore ? 'Loading…' : 'Load more recipes'}</Text>
      </Pressable>}
      {searchOpen && <View accessible={false} style={{ height: 280 }} />}
    </Page>
  );
}

const styles = StyleSheet.create({
  compactToolbar: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  compactCount: { flex: 1, textAlign: 'center', fontSize: 12 },
  iconButton: { width: 44, height: 44, borderWidth: 1, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  activeDot: { position: 'absolute', right: 4, top: 4, width: 7, height: 7, borderRadius: 4 },
  filterBadge: { position: 'absolute', right: -4, top: -5, minWidth: 17, height: 17, borderRadius: 9, textAlign: 'center', overflow: 'hidden', fontSize: 11, fontWeight: '700' },
  compactSearch: { flexDirection: 'row', borderWidth: 1, borderRadius: 9, alignItems: 'center' },
  compactInput: { flex: 1, minHeight: 46, paddingHorizontal: 12, fontSize: 16 },
  clearSearch: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  connection: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 10 },
  connectionText: { fontSize: 13 },
  sections: { flexDirection: 'row', flexWrap: 'wrap', borderBottomWidth: 1, borderBottomColor: '#d5d5cd' },
  sectionButton: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 10, borderBottomWidth: 3 },
  searchToolbar: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  searchBox: { flex: 1, minWidth: 0, justifyContent: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 8 },
  searchInput: { minHeight: 46, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, fontSize: 16 },
  filtersButton: { minHeight: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 12 },
  filtersSheetWrapper: { flex: 1, width: '100%', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingHorizontal: 20, paddingTop: 18, gap: 14 },
  filtersHeader: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  filtersTitle: { fontSize: 24, fontWeight: '700' },
  filtersClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 10 },
  filtersScroll: { flex: 1 },
  filtersContent: { gap: 18, paddingBottom: 12 },
  filtersFooter: { gap: 8, borderTopWidth: 1, paddingTop: 12, paddingBottom: 10 },
  resetButton: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', borderWidth: 1, borderRadius: 9, paddingHorizontal: 14 },
  filtersCount: { fontSize: 13 },
  showResults: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 16 },
  filterGroup: { gap: 8 },
  filterLabel: { fontSize: 14, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 40, borderWidth: 1, borderRadius: 20, justifyContent: 'center', paddingHorizontal: 12 },
  favoriteFilter: { minHeight: 42, alignSelf: 'flex-start', justifyContent: 'center' },
  resultsHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  resultCount: { fontSize: 14 },
  viewChoices: { flexDirection: 'row', gap: 8 },
  recipeGrid: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: 12 },
  recipeList: { flexDirection: 'column' },
  loadMore: { minHeight: 48, borderRadius: 10, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18 },
});
