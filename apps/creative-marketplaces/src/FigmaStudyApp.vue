<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Identity from '@minds-ai-co/ui/components/avatar/Identity.vue'
import Button from '@minds-ai-co/ui/components/button/Button.vue'
import TextSelect from '@minds-ai-co/ui/components/common/TextSelect.vue'
import Popover from '@minds-ai-co/ui/components/common/Popover.vue'
import ShimmerStatus from '@minds-ai-co/ui/components/common/ShimmerStatus.vue'
import ItemRow from '@minds-ai-co/ui/components/sidebar/ItemRow.vue'
import Icon from '@minds-ai-co/ui/components/display/Icon.vue'
import PercentageSummary from '@minds-ai-co/ui/components/display/PercentageSummary.vue'
import SectionLabel from '@minds-ai-co/ui/components/display/SectionLabel.vue'
import LogoFull from '@minds-ai-co/ui/components/logo/LogoFull.vue'
import Loader from '@minds-ai-co/ui/components/feedback/Loader.vue'
import LiquidChartBar from '@minds-ai-co/ui/components/graphs/LiquidChartBar.vue'
import type { createFigmaStudy } from './figma-study.js'

type Study = ReturnType<typeof createFigmaStudy>
const props = defineProps<{
  flow: Pick<Study, 'state' | 'readSelection' | 'chooseAudience' | 'evaluate' | 'reset'> & Partial<Study> & {
    localReview?: boolean
    connecting?: boolean
    cancelConnect?: () => void
    creating?: boolean
    createAudience?: () => void
    openAudiences?: () => void
    refreshAudiences?: () => Promise<void>
    refreshing?: boolean
  }
  onSelection: (listener: () => void) => () => void
}>()
const flow = props.flow
const state = flow.state
const guest = computed(() => flow.localReview && !state.connected)
// A sample result stays readable after sign-in, next to the person's own Audiences.
const keptSample = computed(() => state.connected && state.review?.sample && !state.busy)
const awaitingAudience = computed(() => flow.localReview && state.connected && !state.audienceId)
const audienceHelp = computed(() => {
  if (!state.audiences.length) return {
    title: 'Create your first audience',
    detail: 'Describe who you want to reach in Minds. Your audience will appear here automatically.',
  }
  if (state.audiences.some(item => item.mindCount > 0)) return {
    title: 'Preparing your audience',
    detail: 'Your audience will appear here as soon as the Minds are ready.',
  }
  return {
    title: 'Add Minds to your audience',
    detail: 'Choose an audience in Minds and add at least one Mind to start testing.',
  }
})
const alert = ref<HTMLElement>()
watch(() => state.error, error => {
  if (error) alert.value?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
const frames = computed(() => state.review?.frames ?? state.frames)
const comparing = computed(() => frames.value.length > 1)
const option = (index: number) => String.fromCharCode(65 + index)
const rating = computed(() => state.review?.rating)
const mindCount = (count: number) => count === 1 ? '1 Mind' : count + ' Minds'
const options = computed(() => state.audiences.map(audience => ({
  id: audience.id, label: audience.name, disabled: !audience.mindCount || audience.ready === false,
  avatar: { variant: 'audience' as const },
  subinfo: audience.ready === false && audience.mindCount ? 'Preparing Minds…' : mindCount(audience.mindCount),
})))
const activePreset = computed(() => options.value.find(item => item.id === state.audienceId))
const showAccountPicker = computed(() => {
  if (!options.value.length || flow.connecting || awaitingAudience.value) return false
  if (flow.localReview) return state.connected && !state.busy
  return !state.review && (!flow.connect || state.connected)
})
// Keep the first Audience in sync even if Figma never emits a focus event.
watch(() => awaitingAudience.value || flow.creating, (waiting, _, cleanup) => {
  const refresh = flow.refreshAudiences
  if (!waiting || !refresh) return
  const interval = window.setInterval(refresh, 10000)
  window.addEventListener('focus', refresh)
  cleanup(() => {
    window.clearInterval(interval)
    window.removeEventListener('focus', refresh)
  })
})
const stop = props.onSelection(flow.readSelection)
onMounted(flow.readSelection)
onUnmounted(stop)
</script>

<template>
  <section class="figma-study flex min-h-screen flex-col gap-4 p-5 text-body" aria-label="Design review">
    <header class="flex items-center justify-between">
      <LogoFull />
      <Button v-if="state.connected && flow.disconnect" variant="secondary" size="mini" :disabled="state.busy" @click="flow.disconnect">Disconnect</Button>
      <Button v-else-if="guest && !state.review && !flow.connecting" variant="secondary" size="mini"
        :disabled="state.busy" @click="flow.connect">Sign in</Button>
    </header>

    <SectionLabel v-if="state.review?.previous" size="standard" as="h2" label="Previous review" />
    <div v-if="!state.review?.previous" class="flex gap-2" :class="{ 'guest-selection': guest && !state.review }">
      <div v-if="!frames.length" class="frame-preview flex w-full items-center justify-center rounded-control px-6 text-center text-content-secondary">
        Select one to four frames in Figma.
      </div>
      <figure v-for="(frame, index) in frames" :key="frame.nodeId" class="flex min-w-0 flex-1 flex-col gap-2">
        <div class="frame-preview flex items-center justify-center overflow-hidden rounded-control"
          :class="{ 'rated-preview': rating, 'comparison-preview': comparing }">
          <img :src="frame.preview" alt="" class="h-full w-full object-contain">
        </div>
        <figcaption class="truncate text-supporting text-content-secondary" :title="frame.label">
          {{ comparing ? option(index) + ' · ' : '' }}{{ frame.label }}
        </figcaption>
      </figure>
    </div>

    <Popover v-if="guest && activePreset && !state.busy" label="Audience" variant="items" align="center"
      style="inline-size: var(--reka-popover-trigger-width)">
      <template #activator="{ open }">
        <button type="button" class="flex w-full items-center justify-between gap-2 rounded-control text-left"
          :aria-label="'Audience: ' + activePreset.label">
          <Identity :avatar="activePreset.avatar" :name="activePreset.label" :subtitle="activePreset.subinfo" truncate />
          <Icon name="aox:chevron" class="size-4 shrink-0" :class="open ? '-rotate-90' : 'rotate-90'" aria-hidden="true" />
        </button>
      </template>
      <template #default="{ close }">
        <div class="flex flex-col gap-2">
          <div>
            <button v-for="item in options" :key="item.id" type="button" class="preset-option block w-full rounded-control"
              :aria-pressed="item.id === state.audienceId" @click="close(); flow.chooseAudience(item.id)">
              <ItemRow :avatar="item.avatar" :title="item.label" :subtitle="item.subinfo">
                <template v-if="item.id === state.audienceId" #trailing><Icon name="aox:check" class="size-4" aria-hidden="true" /></template>
              </ItemRow>
            </button>
          </div>
          <Button size="standard" variant="primary" @click="close(); flow.createAudience?.()">Create your own audience</Button>
        </div>
      </template>
    </Popover>
    <TextSelect v-else-if="showAccountPicker"
      size="standard" presentation="identity" trigger-variant="plain"
      label="Audience" single-option-behavior="static"
      :options="options" :model-value="state.audienceId" :disabled="state.busy"
      :action-label="options.length < state.total ? 'Load more audiences' : undefined"
      @action="flow.moreAudiences" @update:model-value="flow.chooseAudience" />

    <template v-if="flow.connecting">
      <div class="flex items-center gap-2" role="status">
        <Loader placement="inline" size="small" /> {{ state.progress }}
      </div>
      <Button size="standard" variant="secondary" @click="flow.cancelConnect">Cancel</Button>
    </template>
    <template v-else-if="awaitingAudience">
      <div class="flex flex-col gap-1" role="status">
        <strong>{{ audienceHelp.title }}</strong>
        <p class="text-content-secondary">{{ audienceHelp.detail }}</p>
      </div>
      <div class="flex flex-col gap-2">
        <Button size="standard" variant="primary" :disabled="state.busy" @click="flow.openAudiences">Open Audiences in Minds</Button>
        <Button size="standard" variant="secondary" :disabled="state.busy || flow.refreshing"
          @click="flow.refreshAudiences">{{ flow.refreshing ? 'Checking…' : 'Check again' }}</Button>
      </div>
    </template>
    <template v-if="state.review && !flow.connecting && (!awaitingAudience || keptSample)">
      <Button v-if="keptSample && activePreset" size="standard" variant="primary"
        @click="flow.evaluate">{{ comparing ? 'Compare designs' : 'Evaluate design' }}</Button>
      <SectionLabel v-if="keptSample" size="standard" as="h2" label="Sample result" />
      <Identity v-if="!flow.localReview || state.busy || keptSample" :avatar="{ variant: 'audience' }" :name="state.review.audience.name"
        :subtitle="mindCount(state.review.audience.mindCount)" truncate />
      <ShimmerStatus v-if="state.busy || state.review.pending" :text="state.review.pending ? 'Collecting comments…' : state.progress" active
        :class="{ 'flex-1': !rating && !state.review.preferences }" />
      <div v-if="rating || state.review.preferences || state.review.findings" class="flex flex-col gap-3" role="status">
        <div v-if="rating" class="flex flex-col gap-2">
          <div class="flex items-baseline gap-1">
            <strong class="text-page-title">{{ rating.average.toFixed(1) }}</strong>
            <span class="text-content-secondary">/ 5</span>
            <span v-if="rating.forecast" class="ml-2 text-supporting text-content-secondary">Projected</span>
          </div>
          <LiquidChartBar :share="rating.average / 5" />
        </div>
        <div v-if="state.review.preferences" class="flex flex-col gap-field">
          <p>Which design do you prefer?</p>
          <span v-if="state.review.forecast" class="text-supporting text-content-secondary">Projected preferences</span>
          <div v-for="(percent, index) in state.review.preferences" :key="index" class="flex min-w-0 flex-col gap-text">
            <PercentageSummary :label="option(index)" :value="percent" variant="caption" placement="spread" />
            <LiquidChartBar :share="percent / 100" />
          </div>
        </div>
        <p v-for="(finding, index) in state.review.findings" :key="index" class="whitespace-pre-wrap">
          {{ finding.summary || finding.keyFinding }}
        </p>
        <article v-for="answer in state.review.replies" :key="answer.mindId" class="flex min-w-0 flex-col gap-2">
          <div class="flex items-center justify-between gap-2">
            <Identity size="small" :avatar-target-key="answer.mindId" :avatar="{ variant: 'individual', imageUrl: answer.imageUrl }"
              :name="answer.persona" :subtitle="answer.discipline" truncate />
            <span class="shrink-0 text-supporting text-content-secondary">{{ answer.value }}</span>
          </div>
          <p class="whitespace-pre-wrap">{{ answer.message }}</p>
        </article>
      </div>
      <template v-if="!state.busy">
        <Button v-if="state.resume" size="standard" variant="primary" @click="flow.check">Check progress</Button>
        <Button v-if="guest" size="standard" variant="primary" @click="flow.connect">Test with your own audience</Button>
        <Button size="standard" variant="secondary" @click="flow.reset">Back to selection</Button>
      </template>
    </template>
    <template v-else-if="!flow.connecting && !awaitingAudience">
      <template v-if="guest || !flow.connect || state.connected">
        <p v-if="!state.audienceId && !state.busy" class="text-content-secondary">Choose an audience with at least one Mind.</p>
        <div class="flex flex-col gap-2">
          <p v-if="comparing">Which design do you prefer?</p>
          <Button size="standard" variant="primary" :disabled="!frames.length || !state.audienceId || state.busy"
            @click="flow.evaluate">{{ comparing ? 'Compare designs' : 'Evaluate design' }}</Button>
          <p v-if="flow.localReview" class="text-supporting text-content-secondary text-center">Only selected frames are sent to Minds for evaluation. Results stay in this plugin.</p>
          <p v-else-if="flow.connect" class="text-supporting text-content-secondary text-center">Saves {{ comparing ? 'these designs' : 'this design' }} as a question in this file’s Study and uses your study allowance. Auto-recharge settings apply.</p>
        </div>
      </template>
      <template v-else>
        <Button id="connect" size="standard" variant="primary" :disabled="state.busy" @click="flow.connect">Connect Minds</Button>
        <p class="text-supporting text-content-secondary text-center" role="status">{{ state.progress || 'Connect to test designs with your audience.' }}</p>
      </template>
    </template>
    <p v-if="state.error" ref="alert" role="alert" class="text-supporting">{{ state.error }}</p>
  </section>
</template>

<style scoped>
.figma-study { overflow-wrap: anywhere; }
header > svg { width: 96px; }
.frame-preview { height: 184px; padding: 12px; background: var(--surface-secondary, hsl(var(--muted))); }
/* Leave room for all four choices and the button above the trigger without covering the header. */
.guest-selection .frame-preview:not(.comparison-preview) { height: 208px; }
.preset-option:is(:hover, :focus-visible, [aria-pressed="true"]) { background: var(--surface-secondary, hsl(var(--muted))); }
.rated-preview { height: 132px; padding: 8px; }
.comparison-preview { height: auto; aspect-ratio: 16 / 10; padding: 0; }
/* The pinned UI release insets its fills and sets a radius inline. Match the
   redesign's edge-to-edge track until both builds use that renderer. */
.figma-study :deep(.liquid-chart-bar) { padding: 0; box-shadow: none; }
.figma-study :deep(.liquid-chart-bar__slot) {
  border-radius: inherit;
  background: var(--liquid-chart-track, var(--minds-design-colors-surfaces-control-light));
}
.figma-study :deep([data-liquid-fill]) { border-radius: 0 !important; }
</style>
