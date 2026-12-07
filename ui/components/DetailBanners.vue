<script setup>
import { computed } from "./detail-computed.js";
import { Raw } from "./Raw.js";
import { icon } from "../icons.js";
import { securityBannerView } from "../detail-model-merge.js";

// Dependabot alerts that merging resolves, or why they could not be read.
defineOptions({ inheritAttrs: false });
const props = defineProps({ state: { type: Object, required: true } });
const banner = computed(() => securityBannerView(props.state));
</script>

<template>
  <template v-if="banner">
    <p v-if="banner.unavailable" class="muted" role="status">Dependabot alerts unavailable. {{ banner.unavailable }}</p>
    <a v-else :class="['security-alert', banner.severity]" :href="banner.href" data-external><Raw :html="icon('shieldWarning')" /><span>Merging this pull request will resolve <template v-if="banner.single">a <strong>{{ banner.severity }}</strong> severity Dependabot alert on</template><template v-else>{{ banner.count }} Dependabot alerts, up to <strong>{{ banner.severity }}</strong> severity, on</template> {{ banner.names }}</span></a>
  </template>
</template>
