import {
  CloudDownloadRounded,
  DownloadForOfflineRounded,
  OpenInNewRounded,
  RefreshRounded,
  SettingsOutlined,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { BasePage } from '@/components/base'
import { SubStoreImportMenu } from '@/components/sub-store/sub-store-import-menu'
import { useVerge } from '@/hooks/use-verge'
import {
  downloadSubStoreAssets,
  downloadSubStoreNode,
  ensureSubStoreServices,
  getSubStoreStatus,
  type SubStoreStatus,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { useThemeMode } from '@/services/states'
import { openExternalUrl } from '@/utils/open-external-url'

const mapSubStoreLocale = (language?: string | null) => {
  if (!language) return 'en'
  const lower = language.toLowerCase()
  if (lower.startsWith('zh')) return 'zh'
  if (lower.startsWith('ru')) return 'ru'
  return 'en'
}

const SubStorePage = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const mode = useThemeMode()
  const isDark = mode !== 'light'
  const { verge, patchVerge } = useVerge()

  const enabled = Boolean(verge?.enable_sub_store)
  const useCustom = Boolean(verge?.use_custom_sub_store)
  const customUrl = (verge?.custom_sub_store_url ?? '')
    .trim()
    .replace(/\/+$/, '')
  const subStoreLang = mapSubStoreLocale(verge?.language)

  const [status, setStatus] = useState<SubStoreStatus | null>(null)
  const [booting, setBooting] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [installingNode, setInstallingNode] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const initServices = useCallback(async () => {
    setBooting(true)
    setBootError(null)
    try {
      const next = enabled
        ? await ensureSubStoreServices()
        : await getSubStoreStatus()
      setStatus(next)
    } catch (error) {
      setBootError(error instanceof Error ? error.message : String(error))
      try {
        setStatus(await getSubStoreStatus())
      } catch {
        // Ignore follow-up status probe failure.
      }
    } finally {
      setBooting(false)
    }
  }, [enabled])

  useEffect(() => {
    void initServices()
  }, [initServices, useCustom, customUrl])

  const handleEnableNow = useLockFn(async () => {
    try {
      await patchVerge({ enable_sub_store: true })
    } catch (error) {
      showNotice.error(error)
    }
  })

  const handleUpdateAssets = useLockFn(async () => {
    setUpdating(true)
    showNotice.info('settings.components.subStore.messages.downloadingAssets')
    try {
      const result = await mutate(() => downloadSubStoreAssets(), {
        id: 'download-sub-store-assets',
        errorNotice: false,
      })
      setStatus(result.value)
      setReloadNonce((n) => n + 1)
      showNotice.success('settings.components.subStore.messages.assetsUpdated')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setUpdating(false)
    }
  })

  const handleDownloadNode = useLockFn(async () => {
    setInstallingNode(true)
    showNotice.info('settings.components.subStore.messages.downloadingNode')
    try {
      const result = await mutate(() => downloadSubStoreNode(), {
        id: 'download-sub-store-node',
        errorNotice: false,
      })
      setStatus(result.value)
      setBootError(null)
      setReloadNonce((n) => n + 1)
      showNotice.success('settings.components.subStore.messages.nodeInstalled')
    } catch (error) {
      showNotice.error(error)
    } finally {
      setInstallingNode(false)
    }
  })

  const activeBackendUrl = useCustom ? customUrl : (status?.backend_url ?? '')

  const subStoreUrl = useMemo(() => {
    if (!status?.frontend_port || !activeBackendUrl) return ''
    const params = new URLSearchParams({
      api: activeBackendUrl,
      verge_theme: isDark ? 'dark' : 'light',
      verge_lang: subStoreLang,
    })
    return `http://127.0.0.1:${status.frontend_port}/?${params.toString()}`
  }, [status?.frontend_port, activeBackendUrl, isDark, subStoreLang])

  const browserUrl = useMemo(() => {
    if (!status?.frontend_port || !activeBackendUrl) return ''
    return `http://127.0.0.1:${status.frontend_port}/?api=${encodeURIComponent(activeBackendUrl)}`
  }, [status?.frontend_port, activeBackendUrl])

  const renderBody = () => {
    if (!enabled) {
      return (
        <Box
          sx={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 3,
          }}
        >
          <Paper
            variant="outlined"
            sx={{ p: 4, maxWidth: 460, textAlign: 'center', borderRadius: 2 }}
          >
            <Typography variant="h6" gutterBottom>
              {t('settings.components.subStore.title')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              {t('settings.components.subStore.messages.disabledHint')}
            </Typography>
            <Button variant="contained" onClick={() => void handleEnableNow()}>
              {t('settings.components.subStore.actions.enableNow')}
            </Button>
          </Paper>
        </Box>
      )
    }

    if (useCustom && !customUrl) {
      return (
        <Box
          sx={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 3,
          }}
        >
          <Paper
            variant="outlined"
            sx={{ p: 4, maxWidth: 460, textAlign: 'center', borderRadius: 2 }}
          >
            <Typography variant="h6" gutterBottom>
              {t('settings.components.subStore.fields.customBackendUrl')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              {t('settings.components.subStore.messages.customUrlRequired')}
            </Typography>
            <Button
              variant="contained"
              onClick={() => void navigate('/settings')}
            >
              {t('settings.components.subStore.actions.openSettings')}
            </Button>
          </Paper>
        </Box>
      )
    }

    if (!useCustom && status && !status.node_available) {
      return (
        <Box
          sx={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 3,
          }}
        >
          <Paper
            variant="outlined"
            sx={{ p: 4, maxWidth: 500, textAlign: 'center', borderRadius: 2 }}
          >
            <Typography variant="h6" gutterBottom>
              {t('settings.components.subStore.messages.nodeRequiredTitle')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              {t('settings.components.subStore.messages.nodeRequiredDesc')}
            </Typography>
            <Stack
              direction="row"
              spacing={1.5}
              sx={{ justifyContent: 'center' }}
            >
              <Button
                variant="contained"
                startIcon={<DownloadForOfflineRounded />}
                loading={installingNode}
                onClick={() => void handleDownloadNode()}
              >
                {t('settings.components.subStore.actions.downloadNode')}
              </Button>
              <Button
                variant="outlined"
                onClick={() => void navigate('/settings')}
              >
                {t('settings.components.subStore.actions.openSettings')}
              </Button>
            </Stack>
          </Paper>
        </Box>
      )
    }

    if (booting && !subStoreUrl) {
      return (
        <Box
          sx={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
          }}
        >
          <CircularProgress size={32} />
          <Typography variant="body2" color="text.secondary">
            {t('settings.components.subStore.messages.starting')}
          </Typography>
        </Box>
      )
    }

    if (!subStoreUrl) {
      return (
        <Box
          sx={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 3,
          }}
        >
          <Paper
            variant="outlined"
            sx={{ p: 4, maxWidth: 480, textAlign: 'center', borderRadius: 2 }}
          >
            <Typography variant="body2" color="error" sx={{ mb: 2 }}>
              {bootError ||
                status?.last_error ||
                t('settings.components.subStore.status.offline')}
            </Typography>
            <Stack
              direction="row"
              spacing={1.5}
              sx={{ justifyContent: 'center' }}
            >
              <Button
                variant="contained"
                loading={booting}
                onClick={() => void initServices()}
              >
                {t('settings.components.subStore.actions.restart')}
              </Button>
              <Button
                variant="outlined"
                loading={updating}
                onClick={() => void handleUpdateAssets()}
              >
                {t('settings.components.subStore.actions.downloadUpdate')}
              </Button>
            </Stack>
          </Paper>
        </Box>
      )
    }

    return (
      <Box
        component="iframe"
        key={`${subStoreUrl}-${reloadNonce}`}
        title="Sub-Store"
        src={subStoreUrl}
        allow="clipboard-write; clipboard-read"
        sx={{
          width: '100%',
          height: '100%',
          border: 'none',
          display: 'block',
          backgroundColor: isDark ? '#181a1b' : '#ffffff',
        }}
      />
    )
  }

  return (
    <BasePage
      full
      title={t('settings.components.subStore.title')}
      contentStyle={{ height: '100%', overflow: 'hidden' }}
      header={
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          {enabled && status && (
            <Chip
              size="small"
              color={status.backend_healthy ? 'success' : 'warning'}
              variant="outlined"
              label={
                useCustom
                  ? `${t('settings.components.subStore.status.custom')} · ${
                      status.backend_healthy
                        ? t('settings.components.subStore.status.online')
                        : t('settings.components.subStore.status.offline')
                    }`
                  : `${t('settings.components.subStore.status.builtIn')}${
                      status.backend_port ? ` :${status.backend_port}` : ''
                    } · ${
                      status.backend_healthy
                        ? t('settings.components.subStore.status.online')
                        : t('settings.components.subStore.status.offline')
                    }`
              }
            />
          )}

          {enabled && (
            <SubStoreImportMenu variant="icon" showOpenSubStore={false} />
          )}

          <Tooltip title={t('settings.components.subStore.actions.reload')}>
            <span>
              <IconButton
                size="small"
                color="inherit"
                disabled={!subStoreUrl}
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshRounded fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip
            title={t('settings.components.subStore.actions.downloadUpdate')}
          >
            <span>
              <IconButton
                size="small"
                color="inherit"
                disabled={updating}
                onClick={() => void handleUpdateAssets()}
              >
                {updating ? (
                  <CircularProgress size={16} color="inherit" />
                ) : (
                  <CloudDownloadRounded fontSize="small" />
                )}
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip
            title={t('settings.components.subStore.actions.openInBrowser')}
          >
            <span>
              <IconButton
                size="small"
                color="inherit"
                disabled={!browserUrl}
                onClick={() => {
                  if (browserUrl) {
                    void openExternalUrl(browserUrl).catch(showNotice.error)
                  }
                }}
              >
                <OpenInNewRounded fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip
            title={t('settings.components.subStore.actions.openSettings')}
          >
            <IconButton
              size="small"
              color="inherit"
              onClick={() => void navigate('/settings')}
            >
              <SettingsOutlined fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      }
    >
      {renderBody()}
    </BasePage>
  )
}

export default SubStorePage
