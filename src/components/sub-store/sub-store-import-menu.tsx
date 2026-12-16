import {
  DescriptionOutlined,
  FolderCopyOutlined,
  HubOutlined,
  OpenInNewRounded,
  RssFeedRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  Stack,
  Typography,
} from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import {
  importSubStoreProfile,
  listSubStoreEntries,
  type SubStoreEntries,
  type SubStoreEntry,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { revalidateQuery } from '@/services/query-client'

interface SubStoreImportMenuProps {
  variant?: 'button' | 'icon'
  showOpenSubStore?: boolean
  onImported?: () => Promise<void> | void
}

const EMPTY_ENTRIES: SubStoreEntries = {
  subs: [],
  collections: [],
  files: [],
}

export const SubStoreImportMenu = ({
  variant = 'button',
  showOpenSubStore = true,
  onImported,
}: SubStoreImportMenuProps) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [loadingEntries, setLoadingEntries] = useState(false)
  const [importingKey, setImportingKey] = useState<string | null>(null)
  const [entries, setEntries] = useState<SubStoreEntries>(EMPTY_ENTRIES)
  const [loadError, setLoadError] = useState<string | null>(null)

  const open = Boolean(anchorEl)

  const handleOpen = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget)
    setLoadingEntries(true)
    setLoadError(null)
    void listSubStoreEntries()
      .then((result) => {
        setEntries(result)
      })
      .catch((error: unknown) => {
        setEntries(EMPTY_ENTRIES)
        setLoadError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        setLoadingEntries(false)
      })
  }

  const handleClose = () => {
    setAnchorEl(null)
  }

  const handleImportEntry = async (entry: SubStoreEntry) => {
    const key = `${entry.kind}:${entry.name}`
    if (importingKey) return
    setImportingKey(key)
    try {
      await mutate(
        () =>
          importSubStoreProfile(
            entry.kind,
            entry.name,
            entry.display_name,
            false,
          ),
        {
          id: 'import-sub-store-profile',
          errorNotice: false,
        },
      )
      await revalidateQuery(['getProfiles'])
      showNotice.success(
        'settings.components.subStore.messages.importSuccess',
        {
          name: entry.display_name,
        },
      )
      handleClose()
      await onImported?.()
    } catch (error) {
      showNotice.error(error)
    } finally {
      setImportingKey(null)
    }
  }

  const totalCount =
    entries.subs.length + entries.collections.length + entries.files.length

  const renderGroup = (
    groupTitle: string,
    items: SubStoreEntry[],
    fallbackIcon: React.ReactNode,
  ) => {
    if (items.length === 0) return null
    return [
      <ListSubheader
        key={`header-${groupTitle}`}
        sx={{ lineHeight: '30px', fontSize: 12, fontWeight: 600 }}
      >
        {groupTitle}
      </ListSubheader>,
      ...items.map((entry) => {
        const key = `${entry.kind}:${entry.name}`
        const isImporting = importingKey === key
        return (
          <MenuItem
            key={key}
            disabled={Boolean(importingKey)}
            onClick={() => void handleImportEntry(entry)}
            sx={{ py: 0.75, minWidth: 260, maxWidth: 380 }}
          >
            <ListItemIcon sx={{ minWidth: 30 }}>
              {isImporting ? (
                <CircularProgress size={16} />
              ) : entry.icon ? (
                <Box
                  component="img"
                  src={entry.icon}
                  alt=""
                  sx={{ width: 18, height: 18, borderRadius: 0.5 }}
                />
              ) : (
                fallbackIcon
              )}
            </ListItemIcon>
            <ListItemText
              primary={
                <Stack
                  direction="row"
                  spacing={0.75}
                  sx={{ alignItems: 'center', justifyContent: 'space-between' }}
                >
                  <Typography variant="body2" noWrap sx={{ maxWidth: 210 }}>
                    {entry.display_name}
                  </Typography>
                  {entry.tags.length > 0 && (
                    <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
                      {entry.tags.slice(0, 2).map((tag) => (
                        <Chip
                          key={tag}
                          label={tag}
                          size="small"
                          sx={{ height: 18, fontSize: 10 }}
                        />
                      ))}
                    </Stack>
                  )}
                </Stack>
              }
            />
          </MenuItem>
        )
      }),
    ]
  }

  return (
    <>
      {variant === 'icon' ? (
        <IconButton
          size="small"
          color="inherit"
          title={t('settings.components.subStore.actions.importToProfiles')}
          onClick={handleOpen}
        >
          <HubOutlined fontSize="small" />
        </IconButton>
      ) : (
        <Button
          variant="outlined"
          size="small"
          startIcon={<HubOutlined fontSize="small" />}
          sx={{ borderRadius: '6px', flexShrink: 0 }}
          title={t('profiles.page.actions.importFromSubStore')}
          onClick={handleOpen}
        >
          Sub-Store
        </Button>
      )}

      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={handleClose}
        slotProps={{
          paper: {
            sx: { maxHeight: 420, minWidth: 260 },
          },
        }}
      >
        {loadingEntries && (
          <MenuItem disabled>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <CircularProgress size={16} />
              <Typography variant="body2">
                {t('settings.components.subStore.messages.loadingEntries')}
              </Typography>
            </Stack>
          </MenuItem>
        )}

        {!loadingEntries && loadError && (
          <MenuItem disabled sx={{ whiteSpace: 'normal', maxWidth: 340 }}>
            <Typography variant="body2" color="error">
              {loadError}
            </Typography>
          </MenuItem>
        )}

        {!loadingEntries && !loadError && totalCount === 0 && (
          <MenuItem disabled sx={{ whiteSpace: 'normal', maxWidth: 320 }}>
            <Typography variant="body2" color="text.secondary">
              {t('settings.components.subStore.messages.noEntries')}
            </Typography>
          </MenuItem>
        )}

        {!loadingEntries && !loadError && (
          <>
            {renderGroup(
              t('settings.components.subStore.messages.subsGroup'),
              entries.subs,
              <RssFeedRounded fontSize="small" />,
            )}
            {renderGroup(
              t('settings.components.subStore.messages.collectionsGroup'),
              entries.collections,
              <FolderCopyOutlined fontSize="small" />,
            )}
            {renderGroup(
              t('settings.components.subStore.messages.filesGroup'),
              entries.files,
              <DescriptionOutlined fontSize="small" />,
            )}
          </>
        )}

        {showOpenSubStore && (
          <>
            <Divider />
            <MenuItem
              onClick={() => {
                handleClose()
                void navigate('/substore')
              }}
            >
              <ListItemIcon sx={{ minWidth: 30 }}>
                <OpenInNewRounded fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t('settings.components.subStore.actions.openSubStore')}
              />
            </MenuItem>
          </>
        )}
      </Menu>
    </>
  )
}
