/**
 * The panel a controller shows when another instance on its list says it
 * took over without a handover (SEC-070-08): what is claimed, and the two
 * decisions, remove that instance or step down. Against mocked API calls.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { api } = vi.hoisted(() => ({ api: { post: vi.fn() } }));
vi.mock('../../../../src/api/client.js', () => ({ default: api }));
vi.mock('../../../../src/ui/Button.js', () => ({
  default: {
    props: ['label', 'disabled', 'loading', 'severity'],
    template:
      '<button type="button" :disabled="disabled || loading" :data-severity="severity">{{ label }}</button>',
  },
}));
vi.mock('../../../../src/components/ConfirmDialog.vue', () => ({
  default: {
    props: ['visible', 'header', 'severity', 'confirmLabel', 'typeToConfirm'],
    emits: ['confirm', 'update:visible'],
    template:
      '<div v-if="visible" class="confirm" :data-severity="severity || \'danger\'" :data-typed="typeToConfirm"><h2>{{ header }}</h2><slot /><button type="button" class="go" @click="$emit(\'confirm\')">{{ confirmLabel }}</button></div>',
  },
}));

const ContestedPanel = (await import('../../../../src/components/instances/ContestedPanel.vue'))
  .default;

const CONTESTED = {
  by_instance_id: 'id-ns2',
  by_name: 'ns2',
  told_by: 'ns3',
  epoch: 7,
  since: '2026-12-03T10:00:00Z',
};
const show = (contested = CONTESTED) =>
  mount(ContestedPanel, { props: { contested, selfName: 'ns1' } });
const track = (w, name) => w.find(`[data-track="instances-contested-${name}"]`);

beforeEach(() => vi.clearAllMocks());

describe('the contested panel', () => {
  it('says who claims the controller, at which epoch, and who reported it, with a warning mark', () => {
    const what = show().find('.contested-what');
    expect(what.text()).toMatch(
      /^ns2 says it took over as the controller at epoch 7 \(first said .+\)\. This instance did not hand over to it and is still the controller\. ns3 reported it\.$/,
    );
    expect(what.find('.cid-status-dot').classes()).toContain('sd-warn');
  });

  it('removes the claimant after a warn confirmation', async () => {
    api.post.mockResolvedValue({ data: { contested: null } });
    const w = show();
    await track(w, 'remove').trigger('click');
    const dialog = w.find('.confirm');
    expect(dialog.attributes('data-severity')).toBe('warn');
    expect(dialog.text()).toContain('Remove ns2?');
    await dialog.find('.go').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/instances/contested/remove', { confirm: true });
    expect(w.emitted('removed')).toHaveLength(1);
  });

  it('steps down after typing this instance’s name, and names the new controller', async () => {
    api.post.mockResolvedValue({ data: { restarting: true } });
    const w = show();
    await track(w, 'step-down').trigger('click');
    const dialog = w.find('.confirm');
    expect(dialog.attributes('data-severity')).toBe('danger');
    expect(dialog.attributes('data-typed')).toBe('ns1');
    await dialog.find('.go').trigger('click');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/instances/contested/step-down', { confirm: true });
    expect(w.emitted('stepped-down')).toEqual([['ns2']]);
  });

  it('shows a refusal under the buttons and stays', async () => {
    api.post.mockRejectedValue({
      response: { data: { error: 'ns2 serves DHCP. Move DHCP to another instance first.' } },
    });
    const w = show();
    await track(w, 'remove').trigger('click');
    await w.find('.confirm .go').trigger('click');
    await flushPromises();
    expect(track(w, 'error').text()).toContain('ns2 serves DHCP');
    expect(w.emitted('removed')).toBeUndefined();
  });
});
