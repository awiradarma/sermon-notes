export interface ParsedDeepLink {
  tab: string | null;
  planDateIso: string | null;
  planDay: number | null;
  graphDatasetId: string | null;
  graphNodeId: string | null;
  viewingNoteId: string | null;
  editingNoteId: string | null;
}

const EMPTY_DEEP_LINK: ParsedDeepLink = {
  tab: null,
  planDateIso: null,
  planDay: null,
  graphDatasetId: null,
  graphNodeId: null,
  viewingNoteId: null,
  editingNoteId: null,
};

export function parseDeepLink(pathname: string, search: string): ParsedDeepLink {
  const params = new URLSearchParams(search);
  const planDateMatch = pathname.match(/^\/plan\/(\d{4}-\d{2}-\d{2})\/?$/);
  if (planDateMatch) {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'plan',
      planDateIso: planDateMatch[1],
    };
  }

  if (pathname === '/plan' || pathname === '/plan/' || pathname === '/today' || pathname === '/today/') {
    const dayParam = Number(params.get('day'));
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'plan',
      planDay: Number.isInteger(dayParam) && dayParam >= 1 ? dayParam : null,
    };
  }

  if (pathname === '/graph' || pathname === '/graph/' || pathname === '/explore' || pathname === '/explore/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'graph',
      graphDatasetId: params.get('dataset'),
      graphNodeId: params.get('node'),
    };
  }

  if (pathname === '/notes/new' || pathname === '/notes/new/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'write',
    };
  }

  const editNoteMatch = pathname.match(/^\/notes\/([^/]+)\/edit\/?$/);
  if (editNoteMatch) {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'write',
      editingNoteId: decodeURIComponent(editNoteMatch[1]),
    };
  }

  const viewNoteMatch = pathname.match(/^\/notes\/([^/]+)\/?$/);
  if (viewNoteMatch) {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'home',
      viewingNoteId: decodeURIComponent(viewNoteMatch[1]),
    };
  }

  if (pathname === '/notes' || pathname === '/notes/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'home',
    };
  }

  if (pathname === '/community' || pathname === '/community/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'community',
    };
  }

  if (pathname === '/insights' || pathname === '/insights/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'insights',
    };
  }

  if (pathname === '/more' || pathname === '/more/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'more',
    };
  }

  if (pathname === '/settings' || pathname === '/settings/') {
    return {
      ...EMPTY_DEEP_LINK,
      tab: 'settings',
    };
  }

  return EMPTY_DEEP_LINK;
}

export function getPathForTab(tab: string): string {
  switch (tab) {
    case 'plan':
      return '/plan';
    case 'home':
      return '/notes';
    case 'community':
      return '/community';
    case 'graph':
      return '/graph';
    case 'insights':
      return '/insights';
    case 'more':
      return '/more';
    case 'settings':
      return '/settings';
    case 'write':
      return '/notes/new';
    default:
      return '/';
  }
}
