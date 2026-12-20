module.exports = {
  preset: 'jest-expo',
  resolver: 'react-native-reanimated/jest/resolver',
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|@shopify/flash-list|@gorhom|react-native-draggable-flatlist|nativewind|react-native-css|one-more-highlight|escape-string-regexp|@stablelib/.*)',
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
