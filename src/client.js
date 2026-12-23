export function createClientPlugin(React, css, dictionaries) {
  const h = React.createElement;
  const { useEffect, useState, useSyncExternalStore } = React;
  const PACKAGE = '@local/model-context-budget';
  const PANEL = `${PACKAGE}:page`;
  const SESSION = `${PACKAGE}:session`;
  const NS = `${PACKAGE}:ui`;
  const CHANNEL = '/api';
  const ENDPOINT = 'local-model-context-budget/budget';

  function Icon({ size = 20 }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3, stroke: 'currentColor', strokeWidth: 1.6 }),
      h('path', { d: 'M7 8h10M7 12h6M7 16h3M16 12v5m-2-2 2 2 2-2', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }));
  }

  function PanelRoot({ renderSlot }) {
    return h(React.Fragment, null, h('style', null, css), renderSlot(SESSION, {}));
  }

  function Page({ sessionId, useProjection, t, call, back, generation }) {
    const selection = useProjection('modelSelection', value => value?.next ?? value?.lastUsed);
    const preset = useProjection('agentPreset');
    const generationId = useSyncExternalStore(
      listener => generation.subscribe(listener), () => generation.getSnapshot()?.id,
    );
    const [view, setView] = useState(null);
    const [error, setError] = useState('');
    const [refreshKey, setRefreshKey] = useState(0);
    useEffect(() => {
      setView(null);
      setError('');
      if (!sessionId) return;
      const controller = new AbortController();
      const { signal } = controller;
      call({ action: 'read', sessionId }, signal).then(response => {
        if (signal.aborted) return;
        if (!response.ok) throw new Error(response.error.message);
        setView({ ...response.value, time: new Date().toLocaleTimeString() });
      }).catch(failure => {
        if (!signal.aborted) setError(failure.message);
      });
      return () => controller.abort();
    }, [sessionId, selection?.provider, selection?.model, preset, generationId, refreshKey]);

    const data = view?.sessionId === sessionId ? view : null;
    const providers = data?.providers.filter(provider => provider.error || provider.models.length);
    const loading = Boolean(sessionId && !data && !error);
    const show = value => Number.isSafeInteger(value) ? value.toLocaleString() : t('unknown');
    const percent = ratio => ratio.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 4 });
    const cell = (value, detail) => h('td', null, show(value),
      detail && h('span', { className: 'mb559-source' }, detail));
    function recentDialogueCell(policy, budget) {
      if (!policy) return cell();
      const quote = policy.retainTail === false;
      const tokens = show(quote ? budget?.quoteTokens : budget?.retainTokens);
      const detail = quote ? t('quoteLimit', { tokens: show(policy.quoteTokens), ratio: percent(policy.quoteRatio) })
        : policy.retainTokens === undefined ? t('retainRatio', { ratio: percent(policy.retainRatio) }) : t('fixed');
      return h('td', null, t(quote ? 'quoteValue' : 'retainValue', { tokens }),
        h('span', { className: 'mb559-source' }, detail));
    }
    function modelRow(provider, model) {
      const current = provider.id === data.selected.provider && model.id === data.selected.model;
      const { policy, budget, budgetError } = model;
      return h('tr', { key: model.id, 'data-current': current },
        h('th', { scope: 'row' }, model.name,
          current && h('strong', { className: 'mb559-current' }, t('current')),
          model.name !== model.id && h('span', { className: 'mb559-source' }, model.id),
          policy?.exactOverride && h('span', { className: 'mb559-source' }, t('override')),
          budgetError && budgetError !== data.policyError && h('span', { className: 'mb559-error' }, budgetError)),
        cell(model.contextWindow), cell(model.defaultOutputTokens), cell(policy?.headroomTokens),
        cell(budget?.thresholdTokens, policy && `${t('ratio')} ${percent(policy.thresholdRatio)}`),
        recentDialogueCell(policy, budget),
        h('td', null, policy ? t(policy.auto ? 'on' : 'off') : t('unknown')));
    }
    function providerTable(provider) {
      const label = provider.name === provider.id ? provider.id : `${provider.name} · ${provider.id}`;
      return h('section', { className: 'mb559-card', key: provider.id },
        h('h2', null, label),
        provider.error && h('p', { className: 'mb559-notice mb559-error' }, provider.error),
        provider.models.length > 0 &&
          h('div', { className: 'mb559-table-wrap', tabIndex: 0, role: 'region', 'aria-label': label },
            h('table', { className: 'mb559-table', 'aria-label': label },
              h('thead', null, h('tr', null,
                ...['model', 'window', 'output', 'headroom', 'threshold', 'recentDialogue', 'auto'].map(key =>
                  h('th', { key, scope: 'col' }, t(key))))),
              h('tbody', null, ...provider.models.map(model => modelRow(provider, model))))));
    }
    return h('main', { className: 'mb559-page', 'aria-busy': loading },
      h('div', { className: 'mb559-body' },
        h('header', { className: 'mb559-head' },
          h('div', null, h('h1', null, t('title')),
            h('p', null, data && `${t('preset')} ${data.presetId ?? t('unknown')} · `, t('subtitle')),
            data && h('p', { role: 'status' }, `${t('current')} ${data.selected.provider} / ${data.selected.model} · ${t('updated')} ${data.time}`)),
          h('div', { className: 'mb559-actions' },
            h('button', { type: 'button', className: 'mb559-button', onClick: back }, t(sessionId ? 'back' : 'close')),
            h('button', { type: 'button', className: 'mb559-button', disabled: !sessionId || loading,
              onClick: () => setRefreshKey(value => value + 1) }, t('refresh')))),
        !sessionId && h('p', { className: 'mb559-notice' }, t('noSession')),
        loading && h('p', { role: 'status', className: 'mb559-note' }, t('loading')),
        error && h('p', { role: 'alert', className: 'mb559-notice mb559-error' }, error),
        data && h(React.Fragment, null,
          data.policyError && h('p', { className: 'mb559-notice mb559-error' }, data.policyError),
          providers.length ? providers.map(providerTable) : h('p', { className: 'mb559-note' }, t('empty')),
          h('p', { className: 'mb559-note' }, t('help')))));
  }

  return {
    inject: ['slots', 'layout', 'locale', 'connection', 'uiSession'],
    apply(ctx) {
      const lifetime = new AbortController();
      ctx.effect(() => ctx.locale.register(NS, dictionaries));
      const t = ctx.locale.bind(NS);
      const call = (payload, signal) => ctx.connection.rpc.call(CHANNEL, ENDPOINT, payload,
        signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal);
      ctx.slots.inject('main', function* () {
        yield ctx.slots.register({ name: 'main', key: PANEL, children: {
          [SESSION]: { kind: 'single', scope: 'session-maybe' },
        } }, PanelRoot);
        yield ctx.slots.register({ name: SESSION, locale: NS, inject: () => ({
          call, back: () => ctx.layout.selectPanel(null), generation: ctx.connection.generation,
        }) }, Page);
      });
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL, order: 30, label: () => t('title'), locale: NS,
      }, Icon));
      ctx.effect(() => () => {
        lifetime.abort();
        if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL) ctx.layout.selectPanel(null);
      });
    },
  };
}
