export interface MockResult {
  success: boolean;
  message: string;
  timestamp: string;
}

export class MockFeatureService {
  /**
   * Executes a mock task for validation within the Schema Swarm pipeline.
   * @param name The name of the process or user executing the mock.
   */
  public executeMockTask(name: string): MockResult {
    return {
      success: true,
      message: `Mock task successfully executed for: ${name}`,
      timestamp: new Date().toISOString()
    };
  }
}