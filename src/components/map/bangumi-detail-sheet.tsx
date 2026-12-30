import PreviewableImage from '@/components/image-preview/previewable-image';
import AddPointBatchButton from '@/components/plan/add-point-batch-button';
import PointListCard from '@/components/point/point-list-card';
import CardListItem from '@/components/ui/card-list-item';
import { getCategoryMessage, translateMessage } from '@/i18n/messages';
import { getBangumiTitle } from '@/lib/localized-data';
import { buildImageUrl } from '@/services/handlers';
import type { Bangumi, Point } from '@/services/types';
import { useMapBrowse } from '@/store/use-map-browse';
import { useMapData } from '@/store/use-map-data';
import { groupPointsForDetails } from '@/utils/plan-point-batches';
import { type DetentChangeEvent, TrueSheet } from '@lodev09/react-native-true-sheet';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import dayjs from 'dayjs';
import { useIsFocused, useNavigation } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Text, useTheme, View } from 'tamagui';

const SECTION_HEADER_HEIGHT = 32;
const BANGUMI_DETAIL_SHEET_DETENTS = [0.25, 0.8];
const DEFAULT_BANGUMI_DETAIL_DETENT_INDEX = BANGUMI_DETAIL_SHEET_DETENTS.length - 1;

type AccordionMode = 'ep' | 'folder';

interface AccordionSection {
  key: string;
  title: string;
  data: Point[];
}

const ITEM_TYPE_HEADER = 'sectionHeader';
const ITEM_TYPE_POINT = 'point';

interface FlatSectionHeader {
  type: typeof ITEM_TYPE_HEADER;
  id: string;
  sectionKey: string;
  title: string;
  count: number;
  expanded: boolean;
  points: Point[];
}

function BangumiCategoryLabel({ category }: { category: string }) {
  const { t } = useTranslation();
  const message = getCategoryMessage(category);
  return message ? translateMessage(t, message) : category;
}

interface FlatPointItem {
  type: typeof ITEM_TYPE_POINT;
  id: string;
  point: Point;
}

type FlatItem = FlatSectionHeader | FlatPointItem;

interface FlatSectionRows {
  key: string;
  collapsedHeader: FlatSectionHeader;
  expandedHeader: FlatSectionHeader;
  pointItems: FlatPointItem[];
}

interface AccordionExpansionState {
  bangumi: Bangumi | undefined;
  // null means all sections are expanded, including the first render of a selection.
  keys: Set<string> | null;
}

interface PendingModeScroll {
  committed: boolean;
  mode: AccordionMode;
  offset: number;
  sticky: boolean;
}

function AccordionControls({
  accordionMode,
  hidden = false,
  onCollapseAll,
  onExpandAll,
  onLayout,
  onSelectMode,
}: {
  accordionMode: AccordionMode;
  hidden?: boolean;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  onSelectMode: (mode: AccordionMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <View
      bg="color-2"
      opacity={hidden ? 0 : 1}
      flexDirection="row"
      items="center"
      px="7px"
      pb="7px"
      gap="7px"
      onLayout={onLayout}
    >
      <View flexDirection="row" gap="0-5" flex={1}>
        <Pressable onPress={() => onSelectMode('ep')}>
          <View
            bg={accordionMode === 'ep' ? 'color-3' : 'transparent'}
            p="7px"
            px="4"
            rounded={accordionMode === 'ep' ? 26 : undefined}
          >
            <Text
              fontWeight={accordionMode === 'ep' ? '600' : '400'}
              color={accordionMode === 'ep' ? 'primary' : 'color-11'}
              fontSize="body"
            >
              {t('episode', { defaultValue: '话数' })}
            </Text>
          </View>
        </Pressable>
        <Pressable onPress={() => onSelectMode('folder')}>
          <View
            bg={accordionMode === 'folder' ? 'color-3' : 'transparent'}
            p="7px"
            px="4"
            rounded={accordionMode === 'folder' ? 26 : undefined}
          >
            <Text
              fontWeight={accordionMode === 'folder' ? '600' : '400'}
              color={accordionMode === 'folder' ? 'primary' : 'color-11'}
              fontSize="body"
            >
              {t('group', { defaultValue: '分组' })}
            </Text>
          </View>
        </Pressable>
      </View>
      <View flexDirection="row" gap="7px">
        <Pressable
          onPress={onCollapseAll}
          style={({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <Text fontSize="footnote" color="primary">
            {t('collapseAll', { defaultValue: '折叠全部' })}
          </Text>
        </Pressable>
        <Pressable
          onPress={onExpandAll}
          style={({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <Text fontSize="footnote" color="primary">
            {t('expandAll', { defaultValue: '展开全部' })}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function groupPoints(
  points: Point[],
  mode: AccordionMode,
  bangumi: Bangumi,
  language: string,
  otherLabel: string,
  unnamedCollectionLabel: string,
): AccordionSection[] {
  if (mode === 'ep') {
    const numericEpMap = new Map<number, Point[]>();
    const namedEpMap = new Map<string, Point[]>();
    const pointsWithoutEp: Point[] = [];
    for (const p of points) {
      if (typeof p.ep === 'number') {
        if (!numericEpMap.has(p.ep)) numericEpMap.set(p.ep, []);
        numericEpMap.get(p.ep)!.push(p);
      } else if (p.ep !== undefined) {
        if (!namedEpMap.has(p.ep)) namedEpMap.set(p.ep, []);
        namedEpMap.get(p.ep)!.push(p);
      } else {
        pointsWithoutEp.push(p);
      }
    }
    const sections: AccordionSection[] = [];
    const numericKeys = Array.from(numericEpMap.keys()).sort((a, b) => a - b);
    for (const k of numericKeys) {
      sections.push({ key: `${bangumi.id}-ep-${k}`, title: `EP${k}`, data: numericEpMap.get(k)! });
    }
    for (const [name, data] of namedEpMap) {
      sections.push({ key: `${bangumi.id}-ep-name-${name}`, title: name, data });
    }
    if (pointsWithoutEp.length > 0) {
      sections.push({ key: `${bangumi.id}-ep-other`, title: otherLabel, data: pointsWithoutEp });
    }
    return sections;
  }

  return groupPointsForDetails(points, getBangumiTitle(bangumi, language), unnamedCollectionLabel);
}

function useBangumiDetailSheet(requestedBangumi: Bangumi | undefined, onDetailsDismiss: () => void, suspended = false) {
  const sheetRef = useRef<TrueSheet>(null);
  const flashListRef = useRef<FlashListRef<FlatItem>>(null);
  const isSheetPresentedRef = useRef(false);
  const isSheetPresentingRef = useRef(false);
  const activeBangumiIdRef = useRef<number | null>(null);
  const loadedBangumiIdRef = useRef<number | null>(null);
  const [savedDetent, setSavedDetent] = useState<{ bangumiId: number | undefined; index: number }>({
    bangumiId: undefined,
    index: DEFAULT_BANGUMI_DETAIL_DETENT_INDEX,
  });
  const currentScrollOffsetRef = useRef(0);
  const pendingScrollRestoreOffsetRef = useRef<number | null>(null);
  const isRouteFocused = useIsFocused();
  const suspendedRef = useRef(suspended);
  const navigation = useNavigation();
  // Keep the mounted work intact until native dismissal finishes, even when the
  // store selection clears or the route blurs. Each mount has its own event token.
  const [session, setSession] = useState<{ bangumi: Bangumi | undefined; key: number }>({
    bangumi: undefined,
    key: 0,
  });
  const activeSessionRef = useRef<typeof session | null>(null);
  const isDismissRequestedRef = useRef(false);
  const isRouteDismissRequestedRef = useRef(false);
  const isSheetDismissingRef = useRef(false);
  const bangumiId = session.bangumi?.id;

  // Render uses the focus context; navigation.isFocused() can still read the previous state.
  if (!session.bangumi && isRouteFocused && !suspended && requestedBangumi) {
    setSession({ bangumi: requestedBangumi, key: session.key + 1 });
  }

  const initialDetentIndex =
    savedDetent.bangumiId === bangumiId ? savedDetent.index : DEFAULT_BANGUMI_DETAIL_DETENT_INDEX;

  useLayoutEffect(() => {
    activeSessionRef.current = session;
    isSheetPresentedRef.current = false;
    isSheetPresentingRef.current = false;
    isDismissRequestedRef.current = false;
    isRouteDismissRequestedRef.current = false;
    isSheetDismissingRef.current = false;
    loadedBangumiIdRef.current = null;
    if (bangumiId !== undefined && activeBangumiIdRef.current !== bangumiId) {
      activeBangumiIdRef.current = bangumiId;
      currentScrollOffsetRef.current = 0;
      pendingScrollRestoreOffsetRef.current = null;
    } else if (bangumiId !== undefined) {
      pendingScrollRestoreOffsetRef.current = currentScrollOffsetRef.current;
    }

    return () => {
      activeSessionRef.current = null;
      isSheetPresentedRef.current = false;
      isSheetPresentingRef.current = false;
    };
  }, [bangumiId, session]);

  // Walking temporarily covers the details without blurring the home route or
  // clearing its work, filter, detent and scroll position. Native events can lag.
  useLayoutEffect(() => {
    suspendedRef.current = suspended;
    if (suspended && isSheetDismissingRef.current) isDismissRequestedRef.current = true;
  }, [suspended]);

  // Native dismiss/load events from an unmounted sheet must not affect its replacement.
  const isCurrentSession = () => activeSessionRef.current === session && session.bangumi !== undefined;
  const isCurrentFocusedSession = () =>
    isCurrentSession() &&
    !suspendedRef.current &&
    navigation.isFocused() &&
    useMapBrowse.getState().openedBangumiDetailsId === bangumiId;

  // Close during native presentation on Android. On iOS, the onDidPresent
  // handler rechecks route focus and selection before closing the session.
  const dismissSheet = useCallback(() => {
    const canDismiss = isSheetPresentedRef.current || (Platform.OS !== 'ios' && isSheetPresentingRef.current);
    if (!canDismiss || isSheetDismissingRef.current) return;
    isDismissRequestedRef.current = true;
    isSheetDismissingRef.current = true;
    void sheetRef.current?.dismiss().catch((error: unknown) => {
      console.warn('Failed to dismiss bangumi detail sheet', error);
    });
  }, []);

  useEffect(() => {
    if (session.bangumi && (suspended || !isRouteFocused || requestedBangumi?.id !== session.bangumi.id)) {
      if (!isRouteFocused) isRouteDismissRequestedRef.current = true;
      dismissSheet();
    }
  }, [dismissSheet, isRouteFocused, requestedBangumi?.id, session, suspended]);

  const handleSheetWillDismiss = () => {
    if (!isCurrentSession()) return;
    isSheetPresentingRef.current = false;
    isSheetDismissingRef.current = true;
  };

  const handleSheetDismiss = () => {
    if (!isCurrentSession()) return;
    isSheetPresentedRef.current = false;
    isSheetPresentingRef.current = false;
    // Only an interactive dismissal of the current work clears its selection.
    // Route blur and selection changes must not clear a replacement work.
    if (!isDismissRequestedRef.current && isCurrentFocusedSession()) {
      onDetailsDismiss();
    }
    if (useMapBrowse.getState().openedBangumiDetailsId !== bangumiId) {
      setSavedDetent({ bangumiId: undefined, index: DEFAULT_BANGUMI_DETAIL_DETENT_INDEX });
      activeBangumiIdRef.current = null;
      currentScrollOffsetRef.current = 0;
      pendingScrollRestoreOffsetRef.current = null;
    }
    setSession({ bangumi: undefined, key: session.key });
  };

  const handleSheetBlur = () => {
    // iOS navigation can finish native dismissal without emitting onDidDismiss.
    // onDidBlur still fires at completion. A stacked sheet's blur while home is
    // focused must keep this sheet mounted instead.
    if (!isCurrentSession() || (navigation.isFocused() && !isRouteDismissRequestedRef.current)) return;
    isDismissRequestedRef.current = true;
    handleSheetDismiss();
  };

  const handleDetentChange = (event: DetentChangeEvent) => {
    if (!isCurrentFocusedSession() || isSheetDismissingRef.current) return;
    const { index } = event.nativeEvent;
    if (Number.isInteger(index) && index >= 0 && index < BANGUMI_DETAIL_SHEET_DETENTS.length) {
      setSavedDetent((previous) =>
        previous.bangumiId === bangumiId && previous.index === index ? previous : { bangumiId, index },
      );
      if (index === 0 && bangumiId !== undefined) {
        useMapBrowse.getState().activateBangumiDetailsMap(bangumiId);
      }
    }
  };

  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!isCurrentFocusedSession() || !isSheetPresentedRef.current || isSheetDismissingRef.current) return;
    currentScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
  };

  const restoreListScrollPosition = () => {
    const offset = pendingScrollRestoreOffsetRef.current;
    if (offset === null || !isSheetPresentedRef.current || loadedBangumiIdRef.current !== activeBangumiIdRef.current) {
      return;
    }

    flashListRef.current?.scrollToOffset({ offset, animated: true });
    currentScrollOffsetRef.current = offset;
    pendingScrollRestoreOffsetRef.current = null;
  };

  const handleListLoad = () => {
    if (!isCurrentFocusedSession()) return;
    loadedBangumiIdRef.current = activeBangumiIdRef.current;
    restoreListScrollPosition();
  };

  const handleSheetPresent = () => {
    if (!isCurrentSession() || isSheetDismissingRef.current) return;
    isSheetPresentingRef.current = false;
    isSheetPresentedRef.current = true;
    if (isCurrentFocusedSession()) {
      restoreListScrollPosition();
    } else {
      dismissSheet();
    }
  };

  const handleSheetWillPresent = () => {
    if (!isCurrentSession() || isSheetDismissingRef.current) return;
    isSheetPresentingRef.current = true;
    // Close requests can arrive before the native start event reaches JS.
    if (!isCurrentFocusedSession()) dismissSheet();
  };

  return {
    flashListRef,
    handleDetentChange,
    handleListLoad,
    handleListScroll,
    handleSheetDismiss,
    handleSheetBlur,
    handleSheetPresent,
    handleSheetWillDismiss,
    handleSheetWillPresent,
    initialDetentIndex,
    selectedBangumi: requestedBangumi?.id === bangumiId ? requestedBangumi : (session.bangumi ?? requestedBangumi),
    shouldRenderSheet: session.bangumi !== undefined,
    sheetKey: session.key,
    sheetRef,
  };
}

function BangumiDetailSheet({ suspended = false }: { suspended?: boolean }) {
  const { t, i18n } = useTranslation();
  const bangumis = useMapData((state) => state.data)?.data.bangumis;
  const openedBangumiDetailsId = useMapBrowse((state) => state.openedBangumiDetailsId);
  const focusPointFromBangumiDetails = useMapBrowse((state) => state.focusPointFromBangumiDetails);
  const closeBangumiDetails = useMapBrowse((state) => state.closeBangumiDetails);
  const requestedBangumi = bangumis?.find((bangumi) => bangumi.id === openedBangumiDetailsId);
  const {
    flashListRef,
    handleDetentChange,
    handleListLoad,
    handleListScroll,
    handleSheetDismiss,
    handleSheetBlur,
    handleSheetPresent,
    handleSheetWillDismiss,
    handleSheetWillPresent,
    initialDetentIndex,
    selectedBangumi,
    shouldRenderSheet,
    sheetKey,
    sheetRef,
  } = useBangumiDetailSheet(requestedBangumi, closeBangumiDetails, suspended);
  const theme = useTheme();
  const sectionHeaderBackground = theme['color-2'].val;
  const sectionHeaderRippleColor = theme['color-5'].val;
  const localizedBangumiTitle = selectedBangumi
    ? getBangumiTitle(selectedBangumi, i18n.resolvedLanguage) || t('work', { defaultValue: '番剧' })
    : '';
  const originalBangumiTitle =
    selectedBangumi?.title && selectedBangumi.title !== localizedBangumiTitle ? selectedBangumi.title : null;
  const coverPreviewLabel = t('previewWorkCover', { title: localizedBangumiTitle });

  const [accordionMode, setAccordionMode] = useState<AccordionMode>('ep');
  const [expansionState, setExpansionState] = useState<AccordionExpansionState>(() => ({
    bangumi: selectedBangumi,
    keys: null,
  }));
  const [controlsHeight, setControlsHeight] = useState(0);
  const [controlsOffset, setControlsOffset] = useState<number | null>(null);
  const [isControlsSticky, setIsControlsSticky] = useState(false);
  const [flashListViewportHeight, setFlashListViewportHeight] = useState(0);
  const currentModeScrollOffsetRef = useRef(0);
  const isControlsStickyRef = useRef(false);
  const pendingModeScrollRef = useRef<PendingModeScroll | null>(null);
  const controlsOffsetRef = useRef(Number.POSITIVE_INFINITY);

  // Reset before the new sheet's children commit, rather than replacing its list data in an effect.
  const isSameExpansionSession = expansionState.bangumi === selectedBangumi;
  const expandedKeys = isSameExpansionSession ? expansionState.keys : null;
  if (!isSameExpansionSession) {
    setExpansionState({ bangumi: selectedBangumi, keys: null });
  }

  // FlashList compares item references at its recycling boundary. Keep point
  // items stable while expansion state only switches the section header.
  const sectionRows = useMemo<FlatSectionRows[]>(() => {
    if (!selectedBangumi) return [];

    return groupPoints(
      selectedBangumi.points,
      accordionMode,
      selectedBangumi,
      i18n.resolvedLanguage ?? i18n.language,
      t('other', { defaultValue: '其他' }),
      t('unnamedCollection', { defaultValue: '未命名合辑' }),
    ).map((section) => {
      const header = {
        type: ITEM_TYPE_HEADER,
        id: `header-${section.key}`,
        sectionKey: section.key,
        title: section.title,
        count: section.data.length,
        points: section.data,
      } as const;

      return {
        key: section.key,
        collapsedHeader: { ...header, expanded: false },
        expandedHeader: { ...header, expanded: true },
        pointItems: section.data.map((point): FlatPointItem => ({
          type: ITEM_TYPE_POINT,
          id: `point-${point.id}-${point.name}`,
          point,
        })),
      };
    });
  }, [accordionMode, i18n.language, i18n.resolvedLanguage, selectedBangumi, t]);

  const allExpanded = sectionRows.length > 0 && (expandedKeys === null || expandedKeys.size === sectionRows.length);

  // 番剧切换时重置列表布局上下文；展开状态已在首次渲染前重置。
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setControlsHeight(0);
    setControlsOffset(null);
    setIsControlsSticky(false);
    currentModeScrollOffsetRef.current = 0;
    isControlsStickyRef.current = false;
    controlsOffsetRef.current = Number.POSITIVE_INFINITY;
    pendingModeScrollRef.current = null;
  }, [selectedBangumi]);

  const setAllSectionsExpanded = (expanded: boolean) => {
    setExpansionState({
      bangumi: selectedBangumi,
      keys: expanded ? null : new Set(),
    });
  };

  const handleAccordionModeChange = (mode: AccordionMode) => {
    if (mode === accordionMode || !selectedBangumi) return;

    const controlsOffset = controlsOffsetRef.current;
    if (Number.isFinite(controlsOffset)) {
      const sticky = isControlsStickyRef.current;
      const maximumNonStickyOffset = Math.max(0, controlsOffset - 1);
      pendingModeScrollRef.current = {
        committed: false,
        mode,
        offset: sticky ? controlsOffset : Math.min(currentModeScrollOffsetRef.current, maximumNonStickyOffset),
        sticky,
      };
    }
    // Commit the new grouping and its expansion state together, without an intermediate collapsed list.
    setExpansionState({
      bangumi: selectedBangumi,
      keys: allExpanded ? null : new Set(),
    });
    setAccordionMode(mode);
  };

  const toggleSection = useCallback(
    (key: string) => {
      setExpansionState((previous) => {
        const previousKeys = previous.bangumi === selectedBangumi ? previous.keys : null;
        const next = new Set(previousKeys ?? sectionRows.map((section) => section.key));
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return { bangumi: selectedBangumi, keys: next };
      });
    },
    [sectionRows, selectedBangumi],
  );

  const handleControlsLayout = (event: LayoutChangeEvent) => {
    const { height, y } = event.nativeEvent.layout;
    controlsOffsetRef.current = y;
    setControlsHeight((previousHeight) => (previousHeight === height ? previousHeight : height));
    setControlsOffset((previousOffset) => (previousOffset === y ? previousOffset : y));
  };

  const handleFlashListViewportLayout = (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setFlashListViewportHeight((previousHeight) => (previousHeight === height ? previousHeight : height));
  };

  const handleFlashListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const scrollOffset = event.nativeEvent.contentOffset.y;
    const pendingScroll = pendingModeScrollRef.current;
    let restoredSticky = false;
    if (pendingScroll) {
      // Ignore scroll events from the previous grouping until the new layout restores its offset.
      const hasReachedRestoredOffset = scrollOffset + 1 >= pendingScroll.offset;
      if (!pendingScroll.committed || (pendingScroll.sticky && !hasReachedRestoredOffset)) return;
      restoredSticky = pendingScroll.sticky;
      pendingModeScrollRef.current = null;
    }

    handleListScroll(event);
    const shouldStick = restoredSticky || scrollOffset >= controlsOffsetRef.current;
    currentModeScrollOffsetRef.current = scrollOffset;
    isControlsStickyRef.current = shouldStick;
    setIsControlsSticky((wasSticky) => (wasSticky === shouldStick ? wasSticky : shouldStick));
  };

  const handleFlashListLayoutCommit = () => {
    const pendingScroll = pendingModeScrollRef.current;
    if (!pendingScroll || pendingScroll.mode !== accordionMode || pendingScroll.committed) return;

    const isAlreadyAtOffset = Math.abs(currentModeScrollOffsetRef.current - pendingScroll.offset) < 1;
    pendingScroll.committed = true;
    currentModeScrollOffsetRef.current = pendingScroll.offset;
    isControlsStickyRef.current = pendingScroll.sticky;
    setIsControlsSticky(pendingScroll.sticky);
    flashListRef.current?.scrollToOffset({ offset: pendingScroll.offset, animated: false });
    if (!pendingScroll.sticky || isAlreadyAtOffset) pendingModeScrollRef.current = null;
  };

  const flatData = useMemo<FlatItem[]>(
    () =>
      sectionRows.flatMap((section) => {
        const expanded = expandedKeys === null || expandedKeys.has(section.key);
        const items: FlatItem[] = [expanded ? section.expandedHeader : section.collapsedHeader];
        if (expanded) items.push(...section.pointItems);
        return items;
      }),
    [expandedKeys, sectionRows],
  );

  const stickyHeaderIndices = useMemo(
    () => flatData.map((item, index) => (item.type === ITEM_TYPE_HEADER ? index : -1)).filter((index) => index >= 0),
    [flatData],
  );

  const minimumContentHeight =
    flashListViewportHeight > 0 && controlsOffset !== null ? flashListViewportHeight + controlsOffset : undefined;

  // This explicit callback is intentional: FlashList ViewHolder compares the
  // renderItem reference, so expansion changes must not invalidate point rows.
  const renderFlashItem = useCallback(
    ({ item }: { item: FlatItem }) => {
      if (item.type === ITEM_TYPE_HEADER) {
        return (
          <Pressable
            android_ripple={{ color: sectionHeaderRippleColor }}
            style={{ height: SECTION_HEADER_HEIGHT, backgroundColor: sectionHeaderBackground }}
            onPress={() => toggleSection(item.sectionKey)}
          >
            <View position="absolute" t={-1} l={0} r={0} h={2} bg="color-2" />
            <View flexDirection="row" items="center" px="7px" h={SECTION_HEADER_HEIGHT} gap="0-5">
              <Text fontWeight="600" fontSize="body" color="color-12" flex={1} numberOfLines={1}>
                {item.title}
              </Text>
              <Text fontSize="caption" color="color-10" mr="0-5">
                {item.count}
              </Text>
              {accordionMode === 'folder' && selectedBangumi ? (
                <AddPointBatchButton
                  compact
                  entries={item.points.map((point) => ({ point, bangumi: selectedBangumi }))}
                  title={`${localizedBangumiTitle} · ${item.title}`}
                />
              ) : null}
              <Text fontSize="footnote" color="color-10">
                {item.expanded ? '▲' : '▼'}
              </Text>
            </View>
          </Pressable>
        );
      }

      if (!selectedBangumi) return null;

      return (
        <CardListItem horizontalInset="7px">
          <PointListCard
            point={item.point}
            bangumi={selectedBangumi}
            description={item.point.mark}
            meta={item.point.folder}
            onPress={() => {
              focusPointFromBangumiDetails({ bangumiId: selectedBangumi.id, pointId: item.point.id });
              void sheetRef.current?.resize(0);
            }}
            showMediaLabels
            showFavorite
            showAddToPlan
          />
        </CardListItem>
      );
    },
    [
      accordionMode,
      focusPointFromBangumiDetails,
      localizedBangumiTitle,
      selectedBangumi,
      sheetRef,
      sectionHeaderBackground,
      sectionHeaderRippleColor,
      toggleSection,
    ],
  );

  // The focused details session owns mount-to-present and its initial detent.
  if (!shouldRenderSheet) return null;

  const coverUri = buildImageUrl(selectedBangumi?.cover ?? '');
  const thumbnailUri = buildImageUrl(selectedBangumi?.cover ?? '', 'plan=h360');
  return (
    <TrueSheet
      key={sheetKey}
      ref={sheetRef}
      initialDetentIndex={initialDetentIndex}
      initialDetentAnimated
      detents={BANGUMI_DETAIL_SHEET_DETENTS}
      scrollableRef={flashListRef}
      dimmed={false}
      backgroundStyle={{ backgroundColor: theme['color-2'].val }}
      cornerRadius={9}
      grabberOptions={{ color: theme.primary.val, adaptive: false, topMargin: 12 }}
      onDidPresent={handleSheetPresent}
      onWillPresent={handleSheetWillPresent}
      onWillDismiss={handleSheetWillDismiss}
      onDidDismiss={handleSheetDismiss}
      onDidBlur={handleSheetBlur}
      onBackPress={suspended ? () => false : undefined}
      onDetentChange={handleDetentChange}
      style={{ flex: 1, paddingTop: 26 }}
    >
      <GestureHandlerRootView style={{ flex: 1 }} onLayout={handleFlashListViewportLayout}>
        <View flex={1}>
          <FlashList
            ref={flashListRef}
            data={flatData}
            maintainVisibleContentPosition={{ disabled: true }}
            renderItem={renderFlashItem}
            getItemType={(item) => item.type}
            keyExtractor={(item: FlatItem) => item.id}
            stickyHeaderIndices={stickyHeaderIndices}
            stickyHeaderConfig={{ offset: controlsHeight }}
            ListHeaderComponentStyle={{ marginBottom: -controlsHeight }}
            onCommitLayoutEffect={handleFlashListLayoutCommit}
            onLoad={handleListLoad}
            onScroll={handleFlashListScroll}
            ListHeaderComponent={
              <>
                <View px="7px" mb="7px" display="flex" flexDirection="row" rounded={9} gap="2-5">
                  <PreviewableImage
                    source={{ uri: thumbnailUri }}
                    previewUri={coverUri || undefined}
                    previewBorderRadius={9}
                    accessibilityLabel={coverPreviewLabel}
                    style={{
                      width: 180,
                      height: 140,
                      borderRadius: 9,
                      backgroundColor: selectedBangumi?.color || theme['color-9'].val,
                    }}
                    contentFit="cover"
                  />
                  <View flex={1}>
                    {localizedBangumiTitle ? (
                      <Text fontWeight="600" fontSize="subtitle" color="color-12" pr="46px" numberOfLines={2}>
                        {localizedBangumiTitle}
                      </Text>
                    ) : null}
                    {originalBangumiTitle ? (
                      <Text fontSize="footnote" color="color-11" mt="0-5" mb="0-5" numberOfLines={1}>
                        {originalBangumiTitle}
                      </Text>
                    ) : null}
                    <View flexDirection="row">
                      {selectedBangumi?.city && (
                        <Text fontSize="footnote" color="color-11">
                          {selectedBangumi?.city} {'· '}
                        </Text>
                      )}
                      <Text fontSize="footnote" color="color-11">
                        <Text color="primary" fontWeight="bold">
                          {selectedBangumi?.points.length}
                        </Text>
                        {t('locationSuffix', { defaultValue: '个巡礼点' })}
                      </Text>
                    </View>
                    <Text fontSize="caption" color="color-11" position="absolute" r="0" b="0">
                      {t('updatedDate', {
                        defaultValue: '最近更新：{{date}}',
                        date: dayjs(selectedBangumi?.modified).format('YYYY-MM-DD HH:mm'),
                      })}
                    </Text>
                  </View>
                  {selectedBangumi?.cat?.trim() ? (
                    <View
                      position="absolute"
                      t="7px"
                      r="7px"
                      px="7px"
                      py="0-5"
                      rounded={5}
                      bg="color-9"
                      style={selectedBangumi.color ? { backgroundColor: selectedBangumi.color } : undefined}
                    >
                      <Text fontSize="caption" color="white" fontWeight="500">
                        <BangumiCategoryLabel category={selectedBangumi.cat} />
                      </Text>
                    </View>
                  ) : null}
                </View>
                <View px="7px" pb="7px" self="flex-start">
                  <AddPointBatchButton
                    entries={selectedBangumi?.points.map((point) => ({ point, bangumi: selectedBangumi })) ?? []}
                    title={localizedBangumiTitle}
                    label={t('addAllWorkLocationsToPlan', { defaultValue: '全部点位加入计划' })}
                  />
                </View>
                <AccordionControls
                  accordionMode={accordionMode}
                  hidden={isControlsSticky}
                  onSelectMode={handleAccordionModeChange}
                  onCollapseAll={() => setAllSectionsExpanded(false)}
                  onExpandAll={() => setAllSectionsExpanded(true)}
                  onLayout={handleControlsLayout}
                />
              </>
            }
            contentContainerStyle={{ paddingBottom: 12, minHeight: minimumContentHeight }}
          />
        </View>
        {isControlsSticky ? (
          <View position="absolute" t={0} l={0} r={0} z={3}>
            <AccordionControls
              accordionMode={accordionMode}
              onSelectMode={handleAccordionModeChange}
              onCollapseAll={() => setAllSectionsExpanded(false)}
              onExpandAll={() => setAllSectionsExpanded(true)}
            />
          </View>
        ) : null}
      </GestureHandlerRootView>
    </TrueSheet>
  );
}

export default BangumiDetailSheet;
