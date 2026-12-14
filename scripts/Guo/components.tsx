import {
  Button,
  HStack,
  Image,
  LazyVGrid,
  NavigationLink,
  ProgressView,
  Rectangle,
  Spacer,
  Text,
  VStack,
  ZStack
} from 'scripting'
import type { PosterItem } from './catalog'
import type { Drama } from './types'
import { theme } from './theme'
import { DetailView } from './views/Detail'
import { errorMessage } from './parse'

export async function perform(action: () => unknown | Promise<unknown>) {
  try {
    await action()
  } catch (error) {
    await Dialog.alert(errorMessage(error))
  }
}

export function Poster({ drama, width = 72 }: { drama: Drama; width?: number }) {
  const fallback = (
    <ZStack frame={{ width, height: width * 1.4 }} background={theme.soft}>
      <Text font="title2" fontWeight="bold" foregroundStyle={theme.accent}>
        {drama.title.slice(0, 2)}
      </Text>
    </ZStack>
  )
  return drama.cover ? (
    <Image
      imageUrl={drama.cover}
      placeholder={fallback}
      resizable
      scaleToFill
      frame={{ width, height: width * 1.4 }}
      clipShape={{ type: 'rect', cornerRadius: 10 }}
    />
  ) : (
    <VStack clipShape={{ type: 'rect', cornerRadius: 10 }}>{fallback}</VStack>
  )
}

export function DramaRow({ drama, subtitle, title }: { drama: Drama; subtitle?: string; title?: string }) {
  const metadata = [drama.category === '短剧' ? '' : drama.category, drama.remark].filter(Boolean).join(' · ')
  return (
    <HStack spacing={14} padding={{ top: 5, bottom: 5 }}>
      <Poster drama={drama} width={60} />
      <VStack alignment="leading" spacing={7}>
        <Text font="headline" foregroundStyle={theme.text} lineLimit={2}>
          {title || drama.title}
        </Text>
        {metadata ? (
          <Text font="caption" foregroundStyle={theme.secondary} lineLimit={1}>
            {metadata}
          </Text>
        ) : null}
        {subtitle ? (
          <Text font="caption" foregroundStyle={theme.accent} lineLimit={1}>
            {subtitle}
          </Text>
        ) : null}
      </VStack>
      <Spacer />
    </HStack>
  )
}

export function PosterTile({ drama }: { drama: PosterItem }) {
  const fallback = (
    <Text font="title" fontWeight="bold" foregroundStyle={theme.accent}>
      {drama.title.slice(0, 2)}
    </Text>
  )
  const badge = drama.heatNote || (drama.episodeCount ? drama.episodeCount + ' 集' : '')
  return (
    <NavigationLink destination={<DetailView initial={drama} />} buttonStyle="plain">
      <VStack alignment="leading" spacing={7}>
        <ZStack alignment="bottomTrailing">
          <Rectangle
            aspectRatio={{ value: 3 / 4, contentMode: 'fit' }}
            fill={theme.soft}
            overlay={
              drama.cover ? <Image imageUrl={drama.cover} placeholder={fallback} resizable scaleToFill /> : fallback
            }
            clipShape={{ type: 'rect', cornerRadius: 12 }}
          />
          {badge ? (
            <VStack padding={6}>
              <Text
                font="caption2"
                fontWeight="semibold"
                foregroundStyle="white"
                lineLimit={1}
                padding={{ horizontal: 6, vertical: 3 }}
                background="rgba(0,0,0,0.58)"
                clipShape={{ type: 'rect', cornerRadius: 6 }}
              >
                {badge}
              </Text>
            </VStack>
          ) : null}
        </ZStack>
        <Text font="subheadline" fontWeight="semibold" foregroundStyle={theme.text} lineLimit={1}>
          {drama.title}
        </Text>
      </VStack>
    </NavigationLink>
  )
}

export function DramaGrid({ items }: { items: Drama[] }) {
  return (
    <LazyVGrid
      columns={[{ size: { type: 'adaptive', min: 130 }, spacing: 12 }]}
      spacing={16}
      padding={{ horizontal: 16 }}
    >
      {items.map(drama => (
        <PosterTile key={drama.id} drama={drama} />
      ))}
    </LazyVGrid>
  )
}
export function Notice({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <VStack spacing={10} padding={20} frame={{ maxWidth: 'infinity' }}>
      <Text font="subheadline" foregroundStyle={theme.secondary} multilineTextAlignment="center">
        {message}
      </Text>
      {retry ? <Button title="重试" systemImage="arrow.clockwise" action={retry} /> : null}
    </VStack>
  )
}

export function Loading({ title = '正在加载…' }: { title?: string }) {
  return (
    <HStack spacing={10} padding={20} frame={{ maxWidth: 'infinity' }}>
      <ProgressView />
      <Text foregroundStyle={theme.secondary}>{title}</Text>
    </HStack>
  )
}
