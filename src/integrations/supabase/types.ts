export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      client_settings: {
        Row: {
          created_at: string
          default_custom_field_storage: string
          profile: string
          updated_at: string
          visitor_email_required: boolean
          visitor_photo_required: boolean
        }
        Insert: {
          created_at?: string
          default_custom_field_storage?: string
          profile: string
          updated_at?: string
          visitor_email_required?: boolean
          visitor_photo_required?: boolean
        }
        Update: {
          created_at?: string
          default_custom_field_storage?: string
          profile?: string
          updated_at?: string
          visitor_email_required?: boolean
          visitor_photo_required?: boolean
        }
        Relationships: []
      }
      user_branding: {
        Row: {
          accent_color: string
          client_logo: string
          client_name: string
          created_at: string
          primary_color: string
          profile: string
          updated_at: string
          user_key: string
        }
        Insert: {
          accent_color?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          primary_color?: string
          profile: string
          updated_at?: string
          user_key: string
        }
        Update: {
          accent_color?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          primary_color?: string
          profile?: string
          updated_at?: string
          user_key?: string
        }
        Relationships: []
      }
      user_client_defaults: {
        Row: {
          created_at: string
          default_rule_id: string | null
          default_rule_name: string | null
          default_site_id: string | null
          default_site_name: string | null
          default_visitor_location_id: string | null
          default_visitor_location_name: string | null
          link_visitor_to_identity: boolean
          profile: string
          system_object_id: string | null
          updated_at: string
          user_key: string
        }
        Insert: {
          created_at?: string
          default_rule_id?: string | null
          default_rule_name?: string | null
          default_site_id?: string | null
          default_site_name?: string | null
          default_visitor_location_id?: string | null
          default_visitor_location_name?: string | null
          link_visitor_to_identity?: boolean
          profile: string
          system_object_id?: string | null
          updated_at?: string
          user_key: string
        }
        Update: {
          created_at?: string
          default_rule_id?: string | null
          default_rule_name?: string | null
          default_site_id?: string | null
          default_site_name?: string | null
          default_visitor_location_id?: string | null
          default_visitor_location_name?: string | null
          link_visitor_to_identity?: boolean
          profile?: string
          system_object_id?: string | null
          updated_at?: string
          user_key?: string
        }
        Relationships: []
      }
      user_defaults: {
        Row: {
          created_at: string
          default_profile: string | null
          updated_at: string
          user_key: string
        }
        Insert: {
          created_at?: string
          default_profile?: string | null
          updated_at?: string
          user_key: string
        }
        Update: {
          created_at?: string
          default_profile?: string | null
          updated_at?: string
          user_key?: string
        }
        Relationships: []
      }
      custom_field_sections: {
        Row: {
          created_at: string
          display_index: number
          display_name: string
          id: string
          profile: string
          section_name: string
          storage: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_index?: number
          display_name: string
          id?: string
          profile?: string
          section_name: string
          storage?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_index?: number
          display_name?: string
          id?: string
          profile?: string
          section_name?: string
          storage?: string
          updated_at?: string
        }
        Relationships: []
      }
      companies: {
        Row: {
          created_at: string
          description: string | null
          id: string
          legal_name: string | null
          name: string
          profile: string
          site_id: string | null
          status: string
          tax_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          legal_name?: string | null
          name: string
          profile?: string
          site_id?: string | null
          status?: string
          tax_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          legal_name?: string | null
          name?: string
          profile?: string
          site_id?: string | null
          status?: string
          tax_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      employer_site_teams: {
        Row: {
          created_at: string
          employer_site_id: string
          id: string
          profile: string
          team_id: string
          team_name: string | null
        }
        Insert: {
          created_at?: string
          employer_site_id: string
          id?: string
          profile: string
          team_id: string
          team_name?: string | null
        }
        Update: {
          created_at?: string
          employer_site_id?: string
          id?: string
          profile?: string
          team_id?: string
          team_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employer_site_teams_employer_site_id_fkey"
            columns: ["employer_site_id"]
            isOneToOne: false
            referencedRelation: "employer_sites"
            referencedColumns: ["id"]
          },
        ]
      }
      employer_sites: {
        Row: {
          codigo: string | null
          created_at: string
          id: string
          nome: string | null
          profile: string
          site_id: string
          updated_at: string
        }
        Insert: {
          codigo?: string | null
          created_at?: string
          id?: string
          nome?: string | null
          profile: string
          site_id: string
          updated_at?: string
        }
        Update: {
          codigo?: string | null
          created_at?: string
          id?: string
          nome?: string | null
          profile?: string
          site_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      client_branding: {
        Row: {
          accent_color: string
          client_logo: string
          client_name: string
          created_at: string
          id: string
          primary_color: string
          profile: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          accent_color?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          id?: string
          primary_color?: string
          profile: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          accent_color?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          id?: string
          primary_color?: string
          profile?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      import_mappings: {
        Row: {
          created_at: string
          default_worker_type_id: string | null
          id: string
          mapping: Json
          name: string
          profile: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          default_worker_type_id?: string | null
          id?: string
          mapping?: Json
          name: string
          profile: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_worker_type_id?: string | null
          id?: string
          mapping?: Json
          name?: string
          profile?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_mappings_default_worker_type_id_fkey"
            columns: ["default_worker_type_id"]
            isOneToOne: false
            referencedRelation: "worker_types"
            referencedColumns: ["id"]
          },
        ]
      }
      company_custom_fields: {
        Row: {
          company_id: string
          created_at: string
          id: string
          site_custom_field_id: string
          updated_at: string
          value: string | null
        }
        Insert: {
          company_id: string
          created_at?: string
          id?: string
          site_custom_field_id: string
          updated_at?: string
          value?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          id?: string
          site_custom_field_id?: string
          updated_at?: string
          value?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "company_custom_fields_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_custom_fields_site_custom_field_id_fkey"
            columns: ["site_custom_field_id"]
            isOneToOne: false
            referencedRelation: "site_custom_fields"
            referencedColumns: ["id"]
          },
        ]
      }
      custom_field_definitions: {
        Row: {
          attachment_accept: string | null
          attachment_enabled: boolean
          attachment_required: boolean
          created_at: string
          custom_field_name: string
          custom_field_type: string | null
          display_name: Json
          etag: string | null
          expiration_enabled: boolean
          id: string
          is_deleted: boolean
          is_local: boolean
          is_read_only: boolean
          profile: string
          section_name: string | null
          storage: string
          synchronization_enabled: boolean
          updated_at: string
        }
        Insert: {
          attachment_accept?: string | null
          attachment_enabled?: boolean
          attachment_required?: boolean
          created_at?: string
          custom_field_name: string
          custom_field_type?: string | null
          display_name?: Json
          etag?: string | null
          expiration_enabled?: boolean
          id?: string
          is_deleted?: boolean
          is_local?: boolean
          is_read_only?: boolean
          profile?: string
          section_name?: string | null
          storage?: string
          synchronization_enabled?: boolean
          updated_at?: string
        }
        Update: {
          attachment_accept?: string | null
          attachment_enabled?: boolean
          attachment_required?: boolean
          created_at?: string
          custom_field_name?: string
          custom_field_type?: string | null
          display_name?: Json
          etag?: string | null
          expiration_enabled?: boolean
          id?: string
          is_deleted?: boolean
          is_local?: boolean
          is_read_only?: boolean
          profile?: string
          section_name?: string | null
          storage?: string
          synchronization_enabled?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cfd_section_fk"
            columns: ["section_name"]
            isOneToOne: false
            referencedRelation: "custom_field_sections"
            referencedColumns: ["section_name"]
          },
        ]
      }
      identities: {
        // LGPD: shadow table. Só o link para o identity do ClearID + metadados
        // locais (company_id, worker_type_id). Nenhuma PII nativa aqui.
        Row: {
          account_id: string | null
          clearid_company_name: string | null
          company_id: string | null
          created_at: string
          etag: string | null
          id: string
          identity_id: string
          is_deleted: boolean
          updated_at: string
          worker_type_id: string | null
        }
        Insert: {
          account_id?: string | null
          clearid_company_name?: string | null
          company_id?: string | null
          created_at?: string
          etag?: string | null
          id?: string
          identity_id: string
          is_deleted?: boolean
          updated_at?: string
          worker_type_id?: string | null
        }
        Update: {
          account_id?: string | null
          clearid_company_name?: string | null
          company_id?: string | null
          created_at?: string
          etag?: string | null
          id?: string
          identity_id?: string
          is_deleted?: boolean
          updated_at?: string
          worker_type_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "identities_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "identities_worker_type_id_fkey"
            columns: ["worker_type_id"]
            isOneToOne: false
            referencedRelation: "worker_types"
            referencedColumns: ["id"]
          },
        ]
      }
      company_attachments: {
        Row: {
          company_id: string
          created_at: string
          custom_field_definition_id: string
          file_name: string
          id: string
          is_current: boolean
          mime_type: string
          size_bytes: number
          storage_path: string
          version: number
        }
        Insert: {
          company_id: string
          created_at?: string
          custom_field_definition_id: string
          file_name: string
          id?: string
          is_current?: boolean
          mime_type: string
          size_bytes: number
          storage_path: string
          version: number
        }
        Update: {
          company_id?: string
          created_at?: string
          custom_field_definition_id?: string
          file_name?: string
          id?: string
          is_current?: boolean
          mime_type?: string
          size_bytes?: number
          storage_path?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "company_attachments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_attachments_custom_field_definition_id_fkey"
            columns: ["custom_field_definition_id"]
            isOneToOne: false
            referencedRelation: "custom_field_definitions"
            referencedColumns: ["id"]
          },
        ]
      }
      identity_attachments: {
        Row: {
          created_at: string
          custom_field_definition_id: string
          file_name: string
          id: string
          identity_id: string
          is_current: boolean
          mime_type: string
          site_custom_field_id: string | null
          size_bytes: number
          storage_path: string
          version: number
        }
        Insert: {
          created_at?: string
          custom_field_definition_id: string
          file_name: string
          id?: string
          identity_id: string
          is_current?: boolean
          mime_type: string
          site_custom_field_id?: string | null
          size_bytes: number
          storage_path: string
          version: number
        }
        Update: {
          created_at?: string
          custom_field_definition_id?: string
          file_name?: string
          id?: string
          identity_id?: string
          is_current?: boolean
          mime_type?: string
          site_custom_field_id?: string | null
          size_bytes?: number
          storage_path?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "identity_attachments_custom_field_definition_id_fkey"
            columns: ["custom_field_definition_id"]
            isOneToOne: false
            referencedRelation: "custom_field_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "identity_attachments_identity_id_fkey"
            columns: ["identity_id"]
            isOneToOne: false
            referencedRelation: "identities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "identity_attachments_site_custom_field_id_fkey"
            columns: ["site_custom_field_id"]
            isOneToOne: false
            referencedRelation: "site_custom_fields"
            referencedColumns: ["id"]
          },
        ]
      }
      identity_custom_fields: {
        Row: {
          created_at: string
          id: string
          identity_id: string
          site_custom_field_id: string
          updated_at: string
          value: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          identity_id: string
          site_custom_field_id: string
          updated_at?: string
          value?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          identity_id?: string
          site_custom_field_id?: string
          updated_at?: string
          value?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "identity_custom_fields_identity_id_fkey"
            columns: ["identity_id"]
            isOneToOne: false
            referencedRelation: "identities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "identity_custom_fields_site_custom_field_id_fkey"
            columns: ["site_custom_field_id"]
            isOneToOne: false
            referencedRelation: "site_custom_fields"
            referencedColumns: ["id"]
          },
        ]
      }
      identity_field_labels: {
        Row: {
          alias: Json
          created_at: string
          display_index: number | null
          display_order: number | null
          field_key: string
          id: string
          is_visible: boolean
          updated_at: string
        }
        Insert: {
          alias?: Json
          created_at?: string
          display_index?: number | null
          display_order?: number | null
          field_key: string
          id?: string
          is_visible?: boolean
          updated_at?: string
        }
        Update: {
          alias?: Json
          created_at?: string
          display_index?: number | null
          display_order?: number | null
          field_key?: string
          id?: string
          is_visible?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      report_recipients: {
        // Destinatários dos relatórios automáticos por cliente, tipo e site (null = todos).
        Row: {
          created_at: string
          email: string
          id: string
          is_active: boolean
          name: string | null
          notes: string | null
          profile: string
          report_type: string
          site_id: string | null
          site_name: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          is_active?: boolean
          name?: string | null
          notes?: string | null
          profile: string
          report_type: string
          site_id?: string | null
          site_name?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          is_active?: boolean
          name?: string | null
          notes?: string | null
          profile?: string
          report_type?: string
          site_id?: string | null
          site_name?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      settings: {
        Row: {
          accent_color: string
          account_id: string | null
          argus_api_key: string | null
          argus_base_url: string
          client_logo: string
          client_name: string
          created_at: string
          default_rule_id: string | null
          default_rule_name: string | null
          default_site_id: string | null
          default_site_name: string | null
          link_visitor_to_identity: boolean
          preferences: Json
          primary_color: string
          system_object_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          accent_color?: string
          account_id?: string | null
          argus_api_key?: string | null
          argus_base_url?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          default_rule_id?: string | null
          default_rule_name?: string | null
          default_site_id?: string | null
          default_site_name?: string | null
          link_visitor_to_identity?: boolean
          preferences?: Json
          primary_color?: string
          system_object_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Update: {
          accent_color?: string
          account_id?: string | null
          argus_api_key?: string | null
          argus_base_url?: string
          client_logo?: string
          client_name?: string
          created_at?: string
          default_rule_id?: string | null
          default_rule_name?: string | null
          default_site_id?: string | null
          default_site_name?: string | null
          link_visitor_to_identity?: boolean
          preferences?: Json
          primary_color?: string
          system_object_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      site_date_rules: {
        Row: {
          block_company_validity: boolean
          block_identity_validity: boolean
          created_at: string
          id: string
          profile: string
          site_id: string
          updated_at: string
        }
        Insert: {
          block_company_validity?: boolean
          block_identity_validity?: boolean
          created_at?: string
          id?: string
          profile: string
          site_id: string
          updated_at?: string
        }
        Update: {
          block_company_validity?: boolean
          block_identity_validity?: boolean
          created_at?: string
          id?: string
          profile?: string
          site_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      access_area_sites: {
        Row: {
          area_name: string
          profile: string
          site_name: string
          updated_at: string
        }
        Insert: {
          area_name: string
          profile: string
          site_name: string
          updated_at?: string
        }
        Update: {
          area_name?: string
          profile?: string
          site_name?: string
          updated_at?: string
        }
        Relationships: []
      }
      access_readers: {
        Row: {
          created_at: string
          direction: string | null
          door: string
          id: string
          manual_access: boolean
          notes: string | null
          profile: string
          side: string
          site_name: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          direction?: string | null
          door: string
          id?: string
          manual_access?: boolean
          notes?: string | null
          profile: string
          side?: string
          site_name?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          direction?: string | null
          door?: string
          id?: string
          manual_access?: boolean
          notes?: string | null
          profile?: string
          side?: string
          site_name?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      access_event_types: {
        Row: {
          category: string
          created_at: string
          id: string
          is_active: boolean
          name: string
          sdk_code: number | null
          sdk_name: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          category: string
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          sdk_code?: number | null
          sdk_name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          category?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          sdk_code?: number | null
          sdk_name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      access_events: {
        Row: {
          area_name: string | null
          created_at: string
          credential: string | null
          credential_code: string | null
          dedupe_key: string
          door: string
          event_timestamp: string
          event_type_id: string
          external_id: string | null
          first_name: string | null
          home_site_id: string | null
          home_site_name: string | null
          id: number
          identity_id: string | null
          imported_by: string | null
          last_name: string | null
          profile: string
          side: string | null
          source: string
          source_file: string | null
          time_zone: string | null
          visitor_identity_id: string | null
        }
        Insert: {
          area_name?: string | null
          created_at?: string
          credential?: string | null
          credential_code?: string | null
          dedupe_key?: string
          door: string
          event_timestamp: string
          event_type_id: string
          external_id?: string | null
          first_name?: string | null
          home_site_id?: string | null
          home_site_name?: string | null
          id?: never
          identity_id?: string | null
          imported_by?: string | null
          last_name?: string | null
          profile: string
          side?: string | null
          source?: string
          source_file?: string | null
          time_zone?: string | null
          visitor_identity_id?: string | null
        }
        Update: {
          area_name?: string | null
          created_at?: string
          credential?: string | null
          credential_code?: string | null
          dedupe_key?: string
          door?: string
          event_timestamp?: string
          event_type_id?: string
          external_id?: string | null
          first_name?: string | null
          home_site_id?: string | null
          home_site_name?: string | null
          id?: never
          identity_id?: string | null
          imported_by?: string | null
          last_name?: string | null
          profile?: string
          side?: string | null
          source?: string
          source_file?: string | null
          time_zone?: string | null
          visitor_identity_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "access_events_event_type_id_fkey"
            columns: ["event_type_id"]
            isOneToOne: false
            referencedRelation: "access_event_types"
            referencedColumns: ["id"]
          },
        ]
      }
      site_custom_fields: {
        Row: {
          created_at: string
          definition_id: string | null
          display_index: number | null
          display_name_override: Json
          entity_type: string
          fillable: boolean
          id: string
          is_active: boolean
          is_required: boolean
          native_field_key: string | null
          profile: string
          related_identity_field_id: string | null
          updated_at: string
          value_range: Json | null
          worker_type_id: string | null
        }
        Insert: {
          created_at?: string
          definition_id?: string | null
          display_index?: number | null
          display_name_override?: Json
          entity_type?: string
          fillable?: boolean
          id?: string
          is_active?: boolean
          is_required?: boolean
          native_field_key?: string | null
          profile: string
          related_identity_field_id?: string | null
          updated_at?: string
          value_range?: Json | null
          worker_type_id?: string | null
        }
        Update: {
          created_at?: string
          definition_id?: string | null
          display_index?: number | null
          display_name_override?: Json
          entity_type?: string
          fillable?: boolean
          id?: string
          is_active?: boolean
          is_required?: boolean
          native_field_key?: string | null
          profile?: string
          related_identity_field_id?: string | null
          updated_at?: string
          value_range?: Json | null
          worker_type_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "site_custom_fields_definition_id_fkey"
            columns: ["definition_id"]
            isOneToOne: false
            referencedRelation: "custom_field_definitions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "site_custom_fields_related_identity_field_id_fkey"
            columns: ["related_identity_field_id"]
            isOneToOne: false
            referencedRelation: "site_custom_fields"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "site_custom_fields_worker_type_id_fkey"
            columns: ["worker_type_id"]
            isOneToOne: false
            referencedRelation: "worker_types"
            referencedColumns: ["id"]
          },
        ]
      }
      special_custom_fields: {
        Row: {
          created_at: string
          custom_field_name: string
          id: string
          label: string | null
          options: Json
          profile: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          custom_field_name: string
          id?: string
          label?: string | null
          options?: Json
          profile: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          custom_field_name?: string
          id?: string
          label?: string | null
          options?: Json
          profile?: string
          updated_at?: string
        }
        Relationships: []
      }
      worker_types: {
        Row: {
          argus_worker_type_code: string | null
          code: string
          created_at: string
          display_index: number | null
          id: string
          is_active: boolean
          name: string
          name_i18n: Json
          profile: string
          updated_at: string
        }
        Insert: {
          argus_worker_type_code?: string | null
          code: string
          created_at?: string
          display_index?: number | null
          id?: string
          is_active?: boolean
          name: string
          name_i18n?: Json
          profile?: string
          updated_at?: string
        }
        Update: {
          argus_worker_type_code?: string | null
          code?: string
          created_at?: string
          display_index?: number | null
          id?: string
          is_active?: boolean
          name?: string
          name_i18n?: Json
          profile?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      access_readers_view: {
        Row: {
          direction: string | null
          direction_by_side: string | null
          door: string | null
          events: number | null
          first_event_at: string | null
          in_catalog: boolean | null
          last_event_at: string | null
          manual_access: boolean | null
          notes: string | null
          profile: string | null
          side: string | null
          site_name: string | null
        }
        Relationships: []
      }
      access_events_view: {
        Row: {
          area_name: string | null
          company_name: string | null
          created_at: string | null
          credential: string | null
          credential_code: string | null
          door: string | null
          event_category: string | null
          event_name: string | null
          event_sdk_name: string | null
          event_timestamp: string | null
          external_id: string | null
          first_name: string | null
          full_name: string | null
          full_name_search: string | null
          home_site_id: string | null
          home_site_name: string | null
          id: number | null
          identity_id: string | null
          imported_by: string | null
          last_name: string | null
          profile: string | null
          side: string | null
          site_name: string | null
          source: string | null
          source_file: string | null
          time_zone: string | null
          visitor_identity_id: string | null
          worker_type: string | null
        }
        Relationships: []
      }
      access_manual_worker_types: {
        Row: {
          id: string | null
          name: string | null
          profile: string | null
        }
        Relationships: []
      }
      worker_type_defaults: {
        Row: {
          id: string | null
          name: string | null
          profile: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      access_events_people: {
        Args: { p_profile: string }
        Returns: {
          clearid_company_name: string | null
          identity_id: string
          registered: boolean
        }[]
      }
      access_report_companies: {
        Args: { p_profile: string }
        Returns: {
          name: string
        }[]
      }
      access_area_sites_sync: {
        Args: { p_profile: string; p_areas: Json }
        Returns: number
      }
      access_events_catalog: {
        Args: { p_profile: string }
        Returns: Json
      }
      access_events_purge: {
        Args: { retain_days?: number }
        Returns: number
      }
      access_manual_register: {
        Args: {
          p_door: string
          p_external_id: string
          p_first_name: string
          p_identity_id: string
          p_last_name: string
          p_profile: string
          p_registered_by: string
          p_side: string
          p_site_id: string
          p_site_name: string
          p_time_zone?: string
        }
        Returns: {
          event_id: number
          registered_at: string
        }[]
      }
      access_readers_usage: {
        Args: {
          p_days?: number
          p_profile: string
          p_time_zone?: string
        }
        Returns: {
          door: string
          events: number
          first_of_day: number
          last_of_day: number
          people: number
          person_days: number
          side: string
        }[]
      }
      access_presence_now: {
        Args: {
          p_confirm_hours?: number
          p_profile: string
          p_window_hours?: number
        }
        Returns: {
          company_name: string | null
          entry_at: string | null
          entry_door: string | null
          external_id: string | null
          full_name: string | null
          identity_id: string | null
          last_area: string | null
          last_at: string
          last_door: string
          last_side: string | null
          person_key: string
          reason: string | null
          site_name: string | null
          status: string
          visitor_identity_id: string | null
          worker_type: string | null
        }[]
      }
      access_presence_company_summary: {
        Args: {
          p_companies?: string[]
          p_day_start?: string
          p_external_like?: string
          p_from: string
          p_name_like?: string
          p_profile: string
          p_sites?: string[]
          p_time_zone?: string
          p_to: string
        }
        Returns: {
          company_name: string | null
          effective_hours: number | null
          people: number
          total_hours: number | null
        }[]
      }
      access_presence_daily: {
        Args: {
          p_day_start?: string
          p_from: string
          p_person?: string
          p_profile: string
          p_site?: string
          p_time_zone?: string
          p_to: string
        }
        Returns: {
          company_name: string | null
          effective_duration: unknown
          effective_hours: number | null
          entries: number
          exits: number
          external_id: string | null
          first_entry_at: string | null
          full_name: string | null
          full_name_search: string | null
          identity_id: string | null
          last_exit_at: string | null
          person_key: string
          site_name: string | null
          total_duration: unknown
          total_hours: number | null
          unpaired_entries: number
          unpaired_exits: number
          work_date: string
          worker_type: string | null
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
