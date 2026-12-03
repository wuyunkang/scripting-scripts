import { App } from './views/App'

/**
 * Home Tab entry point (`Script.env === "home_screen"`).
 *
 * Mounted directly inside Scripting's Home tab rather than presented modally
 * like `index.tsx`, so it returns the root view directly and never calls
 * `Navigation.present` for the root or `Script.exit`.
 */
export default function HomeScreenView() {
  return <App mode="homeTab" />
}
