<!-- A controller that another instance on its list says it replaced, without
     this controller having handed over to it (SEC-070-08). Saying so proves
     nothing, so this instance stays the controller until an admin decides:
     step down (it becomes a replaced controller, FencedPanel.vue) or remove
     the instance, after which nothing it says counts. -->
<template>
  <section class="contested" data-track="instances-contested">
    <p class="contested-what">
      <StatusDot kind="warn" label="Contested" />
      <span>{{ contestedText(contested) }}</span>
    </p>
    <p class="field-help">
      Step down if an administrator promoted {{ claimant }} while this instance was off or cut off.
      Remove {{ claimant }} if nobody did: an instance that says so on its own may be compromised.
    </p>
    <div class="action-buttons">
      <Button
        :label="`Remove ${claimant} and stay the controller`"
        severity="warn"
        size="small"
        :loading="removing"
        data-track="instances-contested-remove"
        @click="confirmingRemove = true"
      />
      <Button
        label="Step down"
        severity="danger"
        outlined
        size="small"
        :loading="steppingDown"
        data-track="instances-contested-step-down"
        @click="confirmingStepDown = true"
      />
    </div>
    <p v-if="error" class="field-error" data-track="instances-contested-error">{{ error }}</p>

    <ConfirmDialog
      :visible="confirmingRemove"
      :header="`Remove ${claimant}?`"
      :confirm-label="`Remove ${claimant}`"
      severity="warn"
      width="36rem"
      :loading="removing"
      data-track="instances-contested-remove-dialog"
      confirm-track="instances-contested-remove-confirm"
      cancel-track="instances-contested-remove-cancel"
      @update:visible="(v) => !v && !removing && (confirmingRemove = false)"
      @confirm="remove"
    >
      <p>
        {{ claimant }} is taken off the list of instances. It gets no more changes, and nothing it
        says counts here.
      </p>
      <p>
        If it serves DHCP, move DHCP to another instance first. Members that follow it come back to
        this instance within a few minutes.
      </p>
    </ConfirmDialog>

    <ConfirmDialog
      :visible="confirmingStepDown"
      header="Step down as the controller?"
      confirm-label="Step down"
      width="36rem"
      :type-to-confirm="selfName"
      :loading="steppingDown"
      data-track="instances-contested-step-down-dialog"
      confirm-track="instances-contested-step-down-confirm"
      cancel-track="instances-contested-step-down-cancel"
      @update:visible="(v) => !v && !steppingDown && (confirmingStepDown = false)"
      @confirm="stepDown"
    >
      <p>{{ claimant }} becomes the only controller. This instance takes no more changes.</p>
      <p>
        A copy of its database and a report of the changes {{ claimant }} never received are kept.
        Rejoin it to {{ claimant }} as a member afterward.
      </p>
      <p>This instance restarts, and you sign in again.</p>
    </ConfirmDialog>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue';
import Button from '../../ui/Button.js';
import ConfirmDialog from '../ConfirmDialog.vue';
import StatusDot from '../StatusDot.vue';
import api from '../../api/client.js';
import { apiError } from '../../utils/format.js';
import { contestedText } from '../../utils/instances.js';

const props = defineProps({
  // `promotion.contested` of GET /api/instances:
  // { by_instance_id, by_name, told_by, epoch, since }.
  contested: { type: Object, required: true },
  // This instance's own name, typed to confirm stepping down.
  selfName: { type: String, default: 'this instance' },
});
// `removed`: the claimant is off the list and this instance stays the
// controller. `stepped-down`: it is restarting as a replaced controller.
const emit = defineEmits(['removed', 'stepped-down']);

const claimant = computed(() => props.contested.by_name || 'the other instance');
const error = ref('');

const confirmingRemove = ref(false);
const removing = ref(false);
async function remove() {
  error.value = '';
  removing.value = true;
  try {
    await api.post('/instances/contested/remove', { confirm: true });
    emit('removed');
  } catch (err) {
    error.value = apiError(err);
  } finally {
    removing.value = false;
    confirmingRemove.value = false;
  }
}

const confirmingStepDown = ref(false);
const steppingDown = ref(false);
async function stepDown() {
  error.value = '';
  steppingDown.value = true;
  try {
    await api.post('/instances/contested/step-down', { confirm: true });
    emit('stepped-down', props.contested.by_name || null);
  } catch (err) {
    error.value = apiError(err);
  } finally {
    steppingDown.value = false;
    confirmingStepDown.value = false;
  }
}
</script>

<style scoped>
.contested {
  max-width: 44rem;
  margin-bottom: 1.25rem;
}
.contested-what {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  margin: 0 0 0.5rem;
}
</style>
