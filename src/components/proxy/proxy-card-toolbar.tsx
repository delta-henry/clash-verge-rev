import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded'
import MyLocationRounded from '@mui/icons-material/MyLocationRounded'
import NetworkCheckRounded from '@mui/icons-material/NetworkCheckRounded'
import SearchOffRounded from '@mui/icons-material/SearchOffRounded'
import SearchRounded from '@mui/icons-material/SearchRounded'
import SortByAlphaRounded from '@mui/icons-material/SortByAlphaRounded'
import SortRounded from '@mui/icons-material/SortRounded'
import VisibilityOffRounded from '@mui/icons-material/VisibilityOffRounded'
import VisibilityRounded from '@mui/icons-material/VisibilityRounded'
import WifiTetheringOffRounded from '@mui/icons-material/WifiTetheringOffRounded'
import WifiTetheringRounded from '@mui/icons-material/WifiTetheringRounded'
import { Box, IconButton, TextField, Tooltip } from '@mui/material'
import { useDebounceFn } from 'ahooks'
import { memo, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseSearchBox, type SearchState } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import delayManager from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { isValidUrl } from '@/utils/network'

import type { ProxySortType } from './use-filter-sort'
import type { HeadState } from './use-head-state'

interface Props {
  delayGroupName: string
  stateKey: string
  defaultUrl?: string
  headState: HeadState
  showLocate?: boolean
  onLocate?: () => void
  onCheckDelay: () => void
  onHeadState: (key: string, patch: Partial<HeadState>) => void
}

export const ProxyCardToolbar = memo(function ProxyCardToolbar({
  delayGroupName,
  stateKey,
  defaultUrl,
  headState,
  showLocate = false,
  onLocate,
  onCheckDelay,
  onHeadState,
}: Props) {
  const { t } = useTranslation()
  const { verge } = useVerge()
  const inputRef = useRef<HTMLInputElement>(null)

  const {
    showType,
    sortType,
    filterText,
    textState,
    testUrl,
    filterMatchCase,
    filterMatchWholeWord,
    filterUseRegularExpression,
  } = headState

  const defaultLatencyUrl =
    verge?.default_latency_test?.trim() ||
    'http://cp.cloudflare.com/generate_204'

  useEffect(() => {
    delayManager.setUrl(
      delayGroupName,
      testUrl?.trim() || defaultUrl || defaultLatencyUrl,
    )
  }, [delayGroupName, testUrl, defaultUrl, defaultLatencyUrl])

  const { run: applyFilter, flush: flushFilter } = useDebounceFn(
    (state: SearchState) => {
      onHeadState(stateKey, {
        filterText: state.text,
        filterMatchCase: state.matchCase,
        filterMatchWholeWord: state.matchWholeWord,
        filterUseRegularExpression: state.useRegularExpression,
      })
    },
    { wait: 250 },
  )

  useEffect(() => {
    if (textState !== 'filter') flushFilter()
  }, [textState, flushFilter])

  useEffect(() => () => flushFilter(), [flushFilter])

  const handleCheckDelay = () => {
    if (testUrl?.trim() && textState !== 'filter') {
      onHeadState(stateKey, { textState: 'url' })
    }
    if (testUrl?.trim() && !isValidUrl(testUrl)) {
      showNotice.warning('proxies.feedback.warnings.invalidTestUrl')
      return
    }
    onCheckDelay()
  }

  const sortTooltip = [
    t('proxies.page.tooltips.sortDefault'),
    t('proxies.page.tooltips.sortDelay'),
    t('proxies.page.tooltips.sortName'),
  ][sortType]

  return (
    <Box
      onClick={(event) => event.stopPropagation()}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        pt: 1,
        pb: 1,
        borderTop: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 0.5,
          flexWrap: 'wrap',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          {showLocate && onLocate && (
            <Tooltip title={t('proxies.page.tooltips.locate')} arrow>
              <IconButton
                size="small"
                color="inherit"
                onClick={onLocate}
                sx={{ color: 'text.secondary' }}
              >
                <MyLocationRounded sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          )}

          <Tooltip title={t('proxies.page.tooltips.delayCheck')} arrow>
            <IconButton
              size="small"
              color="inherit"
              onClick={handleCheckDelay}
              sx={{ color: 'text.secondary' }}
            >
              <NetworkCheckRounded sx={{ fontSize: 16 }} />
            </IconButton>
          </Tooltip>

          <Tooltip title={sortTooltip} arrow>
            <IconButton
              size="small"
              color={sortType !== 0 ? 'primary' : 'inherit'}
              onClick={() =>
                onHeadState(stateKey, {
                  sortType: ((sortType + 1) % 3) as ProxySortType,
                })
              }
              sx={sortType === 0 ? { color: 'text.secondary' } : undefined}
            >
              {sortType === 0 && <SortRounded sx={{ fontSize: 16 }} />}
              {sortType === 1 && <AccessTimeRounded sx={{ fontSize: 16 }} />}
              {sortType === 2 && <SortByAlphaRounded sx={{ fontSize: 16 }} />}
            </IconButton>
          </Tooltip>

          <Tooltip title={t('proxies.page.tooltips.delayCheckUrl')} arrow>
            <IconButton
              size="small"
              color={
                textState === 'url' || Boolean(testUrl?.trim())
                  ? 'primary'
                  : 'inherit'
              }
              onClick={() => {
                onHeadState(stateKey, {
                  textState: textState === 'url' ? null : 'url',
                })
                setTimeout(() => inputRef.current?.focus())
              }}
              sx={
                textState !== 'url' && !testUrl?.trim()
                  ? { color: 'text.secondary' }
                  : undefined
              }
            >
              {textState === 'url' ? (
                <WifiTetheringOffRounded sx={{ fontSize: 16 }} />
              ) : (
                <WifiTetheringRounded sx={{ fontSize: 16 }} />
              )}
            </IconButton>
          </Tooltip>

          <Tooltip
            title={
              showType
                ? t('proxies.page.tooltips.showBasic')
                : t('proxies.page.tooltips.showDetail')
            }
            arrow
          >
            <IconButton
              size="small"
              color="inherit"
              onClick={() => onHeadState(stateKey, { showType: !showType })}
              sx={{ color: 'text.secondary' }}
            >
              {showType ? (
                <VisibilityRounded sx={{ fontSize: 16 }} />
              ) : (
                <VisibilityOffRounded sx={{ fontSize: 16 }} />
              )}
            </IconButton>
          </Tooltip>

          <Tooltip title={t('proxies.page.tooltips.filter')} arrow>
            <IconButton
              size="small"
              color={
                textState === 'filter' || Boolean(filterText.trim())
                  ? 'primary'
                  : 'inherit'
              }
              onClick={() => {
                onHeadState(stateKey, {
                  textState: textState === 'filter' ? null : 'filter',
                })
                setTimeout(() => inputRef.current?.focus())
              }}
              sx={
                textState !== 'filter' && !filterText.trim()
                  ? { color: 'text.secondary' }
                  : undefined
              }
            >
              {textState === 'filter' ? (
                <SearchOffRounded sx={{ fontSize: 16 }} />
              ) : (
                <SearchRounded sx={{ fontSize: 16 }} />
              )}
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {textState === 'filter' && (
        <Box sx={{ width: '100%' }}>
          <BaseSearchBox
            inputRef={inputRef}
            defaultValue={filterText}
            matchCase={filterMatchCase}
            matchWholeWord={filterMatchWholeWord}
            useRegularExpression={filterUseRegularExpression}
            onSearch={(_, state) => applyFilter(state)}
          />
        </Box>
      )}

      {textState === 'url' && (
        <TextField
          inputRef={inputRef}
          autoComplete="new-password"
          hiddenLabel
          autoSave="off"
          fullWidth
          value={testUrl}
          size="small"
          variant="outlined"
          placeholder={t('proxies.page.placeholders.delayCheckUrl')}
          onChange={(event) =>
            onHeadState(stateKey, { testUrl: event.target.value })
          }
          sx={{ input: { py: 0.65, px: 1, fontSize: 12.5 } }}
        />
      )}
    </Box>
  )
})
