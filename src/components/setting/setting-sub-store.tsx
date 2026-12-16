import {
  CloudDownloadRounded,
  DownloadForOfflineRounded,
  RestartAltRounded,
  StopCircleOutlined,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog, Switch, switchChangeValue } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import {
  downloadSubStoreAssets,
  downloadSubStoreNode,
  ensureSubStoreServices,
  getSubStoreStatus,
  restartSubStoreServices,
  stopSubStoreServices,
  type SubStoreStatus,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { isValidUrl } from '@/utils/network'

import { GuardState } from './mods/guard-state'
import { SettingItem, SettingList } from './mods/setting-comp'

interface Props {
  onError?: (err: Error) => void
}

const SettingSubStore = ({ onError }: Props) => {
  const { t } = useTranslation()
  const { verge, patchVerge, mutateVerge } = useVerge()

  const enabled = Boolean(verge?.enable_sub_store)
  const useCustom = Boolean(verge?.use_custom_sub_store)
  const allowLan = verge?.sub_store_host === '0.0.0.0'
  const useProxy = Boolean(verge?.sub_store_use_proxy)
  const savedCustomUrl = verge?.custom_sub_store_url ?? ''

  const [status, setStatus] = useState<SubStoreStatus | null>(null)
  const [customUrlDraft, setCustomUrlDraft] = useState<string | null>(null)
  const customUrlInput = customUrlDraft ?? savedCustomUrl
  const [busyAction, setBusyAction] = useState<
    'assets' | 'node' | 'restart' | 'stop' | null
  >(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [nodePathInput, setNodePathInput] = useState('')
  const [syncCronInput, setSyncCronInput] = useState('')
  const [downloadCronInput, setDownloadCronInput] = useState('')
  const [uploadCronInput, setUploadCronInput] = useState('')

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getSubStoreStatus()
      setStatus(next)
    } catch {
      // Status refresh errors are non-fatal on Settings load.
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus, enabled, useCustom, savedCustomUrl, allowLan, useProxy])

  useEffect(() => {
    if (!enabled || status?.backend_healthy || busyAction !== null) return
    let attempts = 0
    const timer = window.setInterval(() => {
      attempts += 1
      void refreshStatus()
      if (attempts >= 8) {
        window.clearInterval(timer)
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [enabled, status?.backend_healthy, busyAction, refreshStatus])

  const onChangeData = (patch: Partial<IVergeConfig>) => {
    mutateVerge((prev) => ({ ...prev, ...patch }))
  }

  const handleSaveCustomUrl = useLockFn(async () => {
    const trimmed = customUrlInput.trim().replace(/\/+$/, '')
    if (trimmed && !isValidUrl(trimmed)) {
      showNotice.error('settings.components.subStore.messages.invalidCustomUrl')
      return
    }
    try {
      await patchVerge({ custom_sub_store_url: trimmed })
      setCustomUrlDraft(null)
      await refreshStatus()
      showNotice.success('shared.feedback.notifications.saved', 1500)
    } catch (error) {
      if (onError && error instanceof Error) {
        onError(error)
      } else {
        showNotice.error(error)
      }
    }
  })

  const handleDownloadAssets = useLockFn(async () => {
    setBusyAction('assets')
    showNotice.info('settings.components.subStore.messages.downloadingAssets')
    try {
      const result = await mutate(() => downloadSubStoreAssets(), {
        id: 'download-sub-store-assets',
        errorNotice: false,
      })
      setStatus(result.value)
      showNotice.success('settings.components.subStore.messages.assetsUpdated')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setBusyAction(null)
    }
  })

  const handleDownloadNode = useLockFn(async () => {
    setBusyAction('node')
    showNotice.info('settings.components.subStore.messages.downloadingNode')
    try {
      const result = await mutate(() => downloadSubStoreNode(), {
        id: 'download-sub-store-node',
        errorNotice: false,
      })
      setStatus(result.value)
      showNotice.success('settings.components.subStore.messages.nodeInstalled')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setBusyAction(null)
    }
  })

  const handleRestart = useLockFn(async () => {
    setBusyAction('restart')
    try {
      const result = await mutate(() => restartSubStoreServices(), {
        id: 'restart-sub-store-services',
        errorNotice: false,
      })
      setStatus(result.value)
      showNotice.success('settings.components.subStore.messages.restarted')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setBusyAction(null)
    }
  })

  const handleStop = useLockFn(async () => {
    setBusyAction('stop')
    try {
      const result = await mutate(() => stopSubStoreServices(), {
        id: 'stop-sub-store-services',
        errorNotice: false,
      })
      setStatus(result.value)
      showNotice.info('settings.components.subStore.messages.stopped')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setBusyAction(null)
    }
  })

  const openAdvancedDialog = () => {
    setNodePathInput(verge?.sub_store_node_path ?? '')
    setSyncCronInput(verge?.sub_store_backend_sync_cron ?? '')
    setDownloadCronInput(verge?.sub_store_backend_download_cron ?? '')
    setUploadCronInput(verge?.sub_store_backend_upload_cron ?? '')
    setAdvancedOpen(true)
  }

  const handleBrowseNodePath = async () => {
    const selected = await openFileDialog({
      multiple: false,
      directory: false,
    })
    if (typeof selected === 'string') {
      setNodePathInput(selected)
    }
  }

  const handleSaveAdvanced = useLockFn(async () => {
    try {
      await patchVerge({
        sub_store_node_path: nodePathInput.trim(),
        sub_store_backend_sync_cron: syncCronInput.trim(),
        sub_store_backend_download_cron: downloadCronInput.trim(),
        sub_store_backend_upload_cron: uploadCronInput.trim(),
      })
      setAdvancedOpen(false)
      await refreshStatus()
      showNotice.success('shared.feedback.notifications.saved', 1500)
    } catch (error) {
      showNotice.error(error)
    }
  })

  const nodeSourceLabel = (() => {
    switch (status?.node_source) {
      case 'managed':
        return t('settings.components.subStore.status.nodeSourceManaged')
      case 'custom':
        return t('settings.components.subStore.status.nodeSourceCustom')
      case 'system':
        return t('settings.components.subStore.status.nodeSourceSystem')
      default:
        return ''
    }
  })()

  const statusChip = (() => {
    if (!status || !enabled) {
      return (
        <Chip
          size="small"
          label={t('settings.components.subStore.status.stopped')}
          variant="outlined"
        />
      )
    }
    if (status.backend_healthy) {
      return (
        <Chip
          size="small"
          color="success"
          label={
            status.backend_port && !status.use_custom_backend
              ? `${t('settings.components.subStore.status.online')} :${status.backend_port}`
              : t('settings.components.subStore.status.online')
          }
        />
      )
    }
    return (
      <Chip
        size="small"
        color="warning"
        label={t('settings.components.subStore.status.offline')}
      />
    )
  })()

  const versionSummary = [
    status?.backend_version ? `BE ${status.backend_version}` : null,
    status?.frontend_version ? `FE ${status.frontend_version}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <SettingList title={t('settings.components.subStore.title')}>
      <SettingItem
        data-setting-target="settings.components.subStore.fields.enable"
        label={t('settings.components.subStore.fields.enable')}
      >
        <GuardState
          value={enabled}
          valueProps="checked"
          onCatch={onError}
          onFormat={switchChangeValue}
          onChange={(value) => onChangeData({ enable_sub_store: value })}
          onGuard={async (value) => {
            await patchVerge({ enable_sub_store: value })
            if (value) {
              try {
                const next = await ensureSubStoreServices()
                setStatus(next)
              } catch {
                await refreshStatus()
              }
            } else {
              await refreshStatus()
            }
          }}
        >
          <Switch edge="end" />
        </GuardState>
      </SettingItem>

      {enabled && (
        <>
          <SettingItem
            data-setting-target="settings.components.subStore.fields.status"
            label={t('settings.components.subStore.fields.status')}
            secondary={
              status?.last_error
                ? status.last_error
                : versionSummary ||
                  (status?.backend_installed && status?.frontend_installed
                    ? status.backend_url
                    : t('settings.components.subStore.status.notInstalled'))
            }
          >
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              {statusChip}
              <Tooltip
                title={t('settings.components.subStore.actions.downloadUpdate')}
              >
                <span>
                  <IconButton
                    size="small"
                    disabled={busyAction !== null}
                    onClick={() => void handleDownloadAssets()}
                  >
                    <CloudDownloadRounded fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip
                title={t('settings.components.subStore.actions.restart')}
              >
                <span>
                  <IconButton
                    size="small"
                    disabled={busyAction !== null}
                    onClick={() => void handleRestart()}
                  >
                    <RestartAltRounded fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
              {(status?.backend_running || status?.frontend_running) && (
                <Tooltip title={t('settings.components.subStore.actions.stop')}>
                  <span>
                    <IconButton
                      size="small"
                      disabled={busyAction !== null}
                      onClick={() => void handleStop()}
                    >
                      <StopCircleOutlined fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              )}
            </Stack>
          </SettingItem>

          <SettingItem
            data-setting-target="settings.components.subStore.fields.useCustomBackend"
            label={t('settings.components.subStore.fields.useCustomBackend')}
          >
            <GuardState
              value={useCustom}
              valueProps="checked"
              onCatch={onError}
              onFormat={switchChangeValue}
              onChange={(value) =>
                onChangeData({ use_custom_sub_store: value })
              }
              onGuard={async (value) => {
                await patchVerge({ use_custom_sub_store: value })
                if (!value) {
                  try {
                    const next = await ensureSubStoreServices()
                    setStatus(next)
                    return
                  } catch {
                    // Fall through to status refresh.
                  }
                }
                await refreshStatus()
              }}
            >
              <Switch edge="end" />
            </GuardState>
          </SettingItem>

          {useCustom ? (
            <SettingItem
              data-setting-target="settings.components.subStore.fields.customBackendUrl"
              label={t('settings.components.subStore.fields.customBackendUrl')}
            >
              <Stack
                direction="row"
                spacing={1}
                sx={{ width: '58%', minWidth: 200, alignItems: 'center' }}
              >
                <TextField
                  size="small"
                  fullWidth
                  value={customUrlInput}
                  placeholder={t(
                    'settings.components.subStore.placeholders.customBackendUrl',
                  )}
                  onChange={(e) => setCustomUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void handleSaveCustomUrl()
                    }
                  }}
                />
                {customUrlInput.trim().replace(/\/+$/, '') !==
                  savedCustomUrl && (
                  <Button
                    size="small"
                    variant="contained"
                    onClick={() => void handleSaveCustomUrl()}
                  >
                    {t('shared.actions.save')}
                  </Button>
                )}
              </Stack>
            </SettingItem>
          ) : (
            <>
              <SettingItem
                data-setting-target="settings.components.subStore.fields.nodeRuntime"
                label={t('settings.components.subStore.fields.nodeRuntime')}
                secondary={
                  status?.node_available
                    ? `${nodeSourceLabel} ${status.node_version ?? ''} · ${status.node_path ?? ''}`.trim()
                    : t('settings.components.subStore.status.nodeMissing')
                }
              >
                <Button
                  size="small"
                  variant={status?.node_available ? 'outlined' : 'contained'}
                  startIcon={<DownloadForOfflineRounded fontSize="small" />}
                  loading={busyAction === 'node'}
                  disabled={busyAction !== null && busyAction !== 'node'}
                  onClick={() => void handleDownloadNode()}
                >
                  {t('settings.components.subStore.actions.downloadNode')}
                </Button>
              </SettingItem>

              <SettingItem
                data-setting-target="settings.components.subStore.fields.allowLan"
                label={t('settings.components.subStore.fields.allowLan')}
              >
                <GuardState
                  value={allowLan}
                  valueProps="checked"
                  onCatch={onError}
                  onFormat={switchChangeValue}
                  onChange={(value) =>
                    onChangeData({
                      sub_store_host: value ? '0.0.0.0' : '127.0.0.1',
                    })
                  }
                  onGuard={(value) =>
                    patchVerge({
                      sub_store_host: value ? '0.0.0.0' : '127.0.0.1',
                    })
                  }
                >
                  <Switch edge="end" />
                </GuardState>
              </SettingItem>

              <SettingItem
                data-setting-target="settings.components.subStore.fields.useProxy"
                label={t('settings.components.subStore.fields.useProxy')}
              >
                <GuardState
                  value={useProxy}
                  valueProps="checked"
                  onCatch={onError}
                  onFormat={switchChangeValue}
                  onChange={(value) =>
                    onChangeData({ sub_store_use_proxy: value })
                  }
                  onGuard={(value) =>
                    patchVerge({ sub_store_use_proxy: value })
                  }
                >
                  <Switch edge="end" />
                </GuardState>
              </SettingItem>

              <SettingItem
                data-setting-target="settings.components.subStore.fields.advanced"
                label={t('settings.components.subStore.fields.advanced')}
                onClick={openAdvancedDialog}
              />
            </>
          )}
        </>
      )}

      <BaseDialog
        open={advancedOpen}
        title={t('settings.components.subStore.fields.advanced')}
        contentSx={{ width: 460 }}
        okBtn={t('shared.actions.save')}
        cancelBtn={t('shared.actions.cancel')}
        onClose={() => setAdvancedOpen(false)}
        onCancel={() => setAdvancedOpen(false)}
        onOk={() => void handleSaveAdvanced()}
      >
        <List disablePadding>
          <ListItem
            sx={{ px: 0, flexDirection: 'column', alignItems: 'stretch' }}
          >
            <ListItemText
              primary={t('settings.components.subStore.fields.nodePath')}
            />
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <TextField
                size="small"
                fullWidth
                value={nodePathInput}
                placeholder={t(
                  'settings.components.subStore.placeholders.nodePath',
                )}
                onChange={(e) => setNodePathInput(e.target.value)}
              />
              <Button
                size="small"
                variant="outlined"
                onClick={() => void handleBrowseNodePath()}
              >
                {t('settings.components.subStore.actions.selectNodePath')}
              </Button>
            </Stack>
          </ListItem>

          <ListItem
            sx={{ px: 0, flexDirection: 'column', alignItems: 'stretch' }}
          >
            <ListItemText
              primary={t('settings.components.subStore.fields.syncCron')}
            />
            <TextField
              size="small"
              fullWidth
              value={syncCronInput}
              placeholder={t('settings.components.subStore.placeholders.cron')}
              onChange={(e) => setSyncCronInput(e.target.value)}
            />
          </ListItem>

          <ListItem
            sx={{ px: 0, flexDirection: 'column', alignItems: 'stretch' }}
          >
            <ListItemText
              primary={t('settings.components.subStore.fields.downloadCron')}
            />
            <TextField
              size="small"
              fullWidth
              value={downloadCronInput}
              placeholder={t('settings.components.subStore.placeholders.cron')}
              onChange={(e) => setDownloadCronInput(e.target.value)}
            />
          </ListItem>

          <ListItem
            sx={{ px: 0, flexDirection: 'column', alignItems: 'stretch' }}
          >
            <ListItemText
              primary={t('settings.components.subStore.fields.uploadCron')}
            />
            <TextField
              size="small"
              fullWidth
              value={uploadCronInput}
              placeholder={t('settings.components.subStore.placeholders.cron')}
              onChange={(e) => setUploadCronInput(e.target.value)}
            />
          </ListItem>

          {status?.node_path && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="caption" color="text.secondary">
                {`${t('settings.components.subStore.fields.nodeRuntime')}: ${status.node_path}`}
              </Typography>
            </Box>
          )}
        </List>
      </BaseDialog>
    </SettingList>
  )
}

export default SettingSubStore
