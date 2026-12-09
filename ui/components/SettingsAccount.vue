<script setup>
import { computed } from "vue";
import { icon } from "../icons.js";
import { accountBudget } from "../account-budget.js";
import { avatarLetter, avatarSource, hostname } from "../settings-model.js";
import SettingsAction from "./SettingsAction.vue";
import { nativeSwitch } from "../platform.js";

const { account, state, desktop } = defineProps({ account: Object, state: Object, desktop: Boolean });
const host = computed(() => hostname(account.host));
const unsupported = computed(() => !state.demo && !["github.com", "api.github.com"].includes(host.value));
const missing = computed(() => !unsupported.value && Boolean(state.credentialMissing?.includes(account.id)));
const reauth = computed(() => missing.value && !desktop);
const description = computed(() => unsupported.value ? `${host.value} · Unsupported host` : missing.value
  ? desktop ? "Signed out — add the account again to replace its token" : "Signed out — tap to sign in again"
  : desktop ? `${account.login} · ${host.value}${account.enabled ? "" : " · paused"}` : host.value);
const limit = computed(() => state.rateLimits?.[account.id]);
const budget = computed(() => missing.value ? undefined : accountBudget(limit.value));
const tone = computed(() => budget.value.fraction < 0.1 ? "settings-budget-warning settings-destructive"
  : budget.value.fraction < 0.25 ? "settings-budget-warning" : "");
</script>

<template>
  <component :is="reauth ? 'button' : 'div'" class="settings-account" :class="{ 'settings-account-reauth': reauth }"
    :type="reauth ? 'button' : undefined" :data-settings="reauth ? 'addAccount' : undefined" :data-value="reauth ? account.host : undefined">
    <img v-if="avatarSource(account)" class="settings-avatar" alt="" :src="avatarSource(account)">
    <span v-else class="settings-avatar" aria-hidden="true">{{ avatarLetter(account) }}</span>
    <span class="settings-account-name"><span>{{ account.displayName || account.login }}</span>
      <small :class="{ 'settings-destructive': missing }">{{ description }}</small></span>
    <span v-if="reauth" class="settings-destructive" aria-hidden="true" v-html="icon('warning')"></span>
    <template v-else>
      <template v-if="!missing">
        <span v-if="!budget && desktop" class="settings-small">No rate-limit data yet</span>
        <span v-else-if="budget && !desktop" class="settings-small" :class="tone">API {{ Math.floor(budget.fraction * 100) }}% left</span>
        <span v-else-if="budget" class="settings-budget" :class="{ 'is-low': budget.fraction < 0.15 }">
          <meter :aria-label="`${limit.remaining} of ${limit.limit} API requests left`" min="0" :max="limit.limit" :value="limit.remaining"></meter>
          <span>{{ limit.remaining.toLocaleString() }}/{{ limit.limit.toLocaleString() }}&nbsp;·&nbsp;resets {{ budget.reset }}</span></span>
      </template>
      <SettingsAction v-if="missing" command="addAccount" :payload="account.host">Sign In…</SettingsAction>
      <template v-if="desktop">
        <label v-if="!unsupported"><span class="sr-only">Sync {{ account.login }}</span>
          <input class="settings-switch" type="checkbox" :switch="nativeSwitch" role="switch" :data-account="account.id" :checked="account.enabled"></label>
        <SettingsAction command="removeAccount" :payload="account.id">Remove</SettingsAction>
      </template>
    </template>
  </component>
</template>
