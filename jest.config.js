module.exports = {
  preset: 'jest-expo',
  resolver: 'react-native-reanimated/jest/resolver',
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|@shopify/flash-list|@gorhom|nativewind|one-more-highlight|escape-string-regexp|@stablelib))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/.claude/',
    '<rootDir>/.worktrees/',
    '<rootDir>/e2e/web/',
    '/__tests__/unit/scripts/',
    '\\.stories\\.tsx$',
  ],
  modulePathIgnorePatterns: ['<rootDir>/.worktrees/'],
  setupFilesAfterEnv: ['./jest.setup.js'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    '^@react-native-async-storage/async-storage$': '<rootDir>/__mocks__/async-storage.js',
    '^react-native-reanimated$': '<rootDir>/node_modules/react-native-reanimated/mock',
    '^react-native-worklets$': '<rootDir>/node_modules/react-native-worklets/src/mock',
    useEnsureGestureHandlerRootView$: '<rootDir>/__mocks__/useEnsureGestureHandlerRootView.js',
    '\\.css$': '<rootDir>/__mocks__/style-mock.js',
  },
}
