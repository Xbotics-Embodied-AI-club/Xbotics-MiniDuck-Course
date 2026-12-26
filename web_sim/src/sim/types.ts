export const OBS_DIM = 61;
export const ACT_DIM = 14;
export const CONTROL_HZ = 50;
export const PHYSICS_DT = 0.005;
export const DECIMATION = 4;
export const CTRL_DT = PHYSICS_DT * DECIMATION;

/** The robot's built-in moves in the order of its policy registry; each is done by one policy file of that name. */
export const POLICY_CORE_SLOTS = [
  "standup",
  "velstand-flat",
  "sitstand",
  "ground-pick",
  "ball-kick",
  "roulade",
] as const;
export type PolicyCoreSlot = (typeof POLICY_CORE_SLOTS)[number];

export type CommandMode =
  | "stand"
  | "walk"
  | "sitstand"
  | "phase_cycle"
  | "oneshot"
  | "custom";

export type MouthPolicy = "follow_remote" | "open_until_ms" | "force_close";
export type StiffnessMode = "training" | "tunable";
export type JointVelSource = "current" | "previous";

export interface ObsSegment {
  name:
    | "base_ang_vel"
    | "projected_gravity"
    | "joint_pos_rel"
    | "joint_vel"
    | "last_action"
    | "command";
  start: number;
  size: number;
  unit: string;
  source?: JointVelSource;
}

export interface PolicyActionConfig {
  scale: number;
  legs_alpha: number;
  head_alpha: number;
  limit_joint_targets: boolean;
}

export interface PolicyBehaviorConfig {
  command_mode: CommandMode;
  duration_ms: number;
  phase_period_ms: number;
  mouth_policy: MouthPolicy;
  mouth_open_until_ms: number;
  disable_fall_reflex: boolean;
  reset_feedback_on_enter: boolean;
  stiffness_mode: StiffnessMode;
  walk_enter_threshold: number;
  stand_exit_threshold: number;
}

export interface PolicyConfigV1 {
  schema_version: 1;
  hardware_id: string;
  slot: string;
  name: string;
  skill: string;
  hashes: {
    onnx_sha256?: string;
    mdp_sha256?: string;
  };
  control_hz: number;
  obs_dim: number;
  act_dim: number;
  joint_names: string[];
  default_joint_pos: number[];
  obs_layout: ObsSegment[];
  action: PolicyActionConfig;
  behavior: PolicyBehaviorConfig;
}

export interface BamParams {
  kt: number;
  error_gain_ratio: number;
  R: number;
  armature: number;
  q_offset: number;
  command_delay: number;
  friction_base: number;
  friction_stribeck: number;
  load_friction_motor: number;
  load_friction_external: number;
  load_friction_motor_stribeck: number;
  load_friction_external_stribeck: number;
  load_friction_motor_quad: number;
  load_friction_external_quad: number;
  dtheta_stribeck: number;
  alpha: number;
  friction_viscous: number;
  max_velocity: number;
  kp: number;
  error_gain: number;
  max_pwm: number;
  vin: number;
  vin_drop_gain: number;
  vin_min: number;
  force_limit: number;
}

export interface HardwareBundle {
  hardware_id: string;
  servo: string;
  physics_dt: number;
  control_hz: number;
  decimation: number;
  col_meshes: string[];
  bam: BamParams;
  joint_ranges: Record<string, [number, number]>;
}

export interface PolicyIndexEntry {
  slot: string;
  label: string;
  skill: string;
  onnx: string;
  config: string;
  command_mode: CommandMode;
}

export type RobotStateMode =
  | "STANDING"
  | "WALKING"
  | "SITTING"
  | "RISING_UP"
  | "SKILL"
  | "CUSTOM_POLICY"
  | "FALLEN"
  | "RECOVERING"
  | "LIMP";

export type SoundTag =
  | "alarm"
  | "greet"
  | "inquire"
  | "peck"
  | "chirp"
  | "coo"
  | "wheee";

export interface RemoteInputState {
  vxTarget: number;
  vyTarget: number;
  wzTarget: number;
  headPitchTarget: number;
  headYawTarget: number;
  sitRequested: boolean;
  mouthRequested: boolean;
  limpRequested: boolean;
  pendingSkillSlot: string | null;
}

export interface TelemetrySnapshot {
  time: number;
  state: RobotStateMode;
  activeSlot: string;
  activeLabel: string;
  mouthOpen: boolean;
  busVoltage: number;
  maxTorqueRatio: number;
  gyro: [number, number, number];
  projGravity: [number, number, number];
  eulerDeg: [number, number, number]; // roll, pitch, yaw
  cmdVel: [number, number, number];
  actualVel: [number, number, number];
  jointPos: Float32Array;
  jointTarget: Float32Array;
  obs: Float32Array;
}
