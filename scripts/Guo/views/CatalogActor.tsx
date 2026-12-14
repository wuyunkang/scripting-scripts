import { HStack, Image, NavigationLink, ScrollView, Spacer, Text, VStack } from 'scripting'
import { actorPage, type Actor } from '../catalog'
import { DramaGrid, Notice } from '../components'
import { theme } from '../theme'
import { Footer, usePage } from './CatalogPage'

function Avatar({ person }: { person: Actor }) {
  return (
    <HStack spacing={12}>
      {person.avatar ? (
        <Image imageUrl={person.avatar} resizable scaleToFill frame={{ width: 52, height: 52 }} clipShape="circle" />
      ) : null}
      <VStack alignment="leading" spacing={5}>
        <Text font="headline">{person.name}</Text>
        {person.note ? (
          <Text font="subheadline" foregroundStyle={theme.secondary} lineLimit={3}>
            {person.note}
          </Text>
        ) : null}
      </VStack>
      <Spacer />
    </HStack>
  )
}

export function ActorLink({ person }: { person: Actor }) {
  return (
    <NavigationLink destination={<ActorView id={person.id} name={person.name} initial={person} />} buttonStyle="plain">
      <HStack>
        <Avatar person={person} />
        <Image systemName="chevron.right" font="caption" foregroundStyle={theme.secondary} />
      </HStack>
    </NavigationLink>
  )
}

export function ActorView({ id, name = '', initial }: { id: string; name?: string; initial?: Actor }) {
  const state = usePage(id || name, (cursor, signal) => actorPage(id, name, cursor, signal))
  const { profile, items, warning } = state.data
  const person = profile?.avatar || profile?.note ? profile : initial
  return (
    <ScrollView navigationTitle={name || profile?.name || '演员'} background={theme.background}>
      <VStack spacing={16} padding={{ vertical: 16 }}>
        {person ? (
          <VStack padding={{ horizontal: 16 }}>
            <Avatar person={person} />
          </VStack>
        ) : null}
        {warning ? <Notice message={warning} /> : null}
        <DramaGrid items={items} />
        <Footer state={state} />
      </VStack>
    </ScrollView>
  )
}
