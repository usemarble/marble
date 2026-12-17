/** Keep in step with the version in server.json. */
export const MCP_SERVER_VERSION = "1.1.0";

export const MCP_TOOL_GROUPS = [
  {
    name: "Posts",
    description: "Read, search, create, update, and delete Marble posts.",
    tools: [
      {
        name: "get_posts",
        description:
          "Get a paginated list of Marble posts with optional filters.",
      },
      {
        name: "search_posts",
        description: "Search posts by title and content.",
      },
      { name: "get_post", description: "Get a single post by ID or slug." },
      { name: "create_post", description: "Create a new post." },
      {
        name: "update_post",
        description: "Update an existing post by ID or slug.",
      },
      { name: "delete_post", description: "Delete a post by ID or slug." },
    ],
  },
  {
    name: "Categories",
    description: "Manage categories in your Marble workspace.",
    tools: [
      {
        name: "get_categories",
        description: "Get a paginated list of categories.",
      },
      {
        name: "get_category",
        description: "Get a single category by ID or slug.",
      },
      { name: "create_category", description: "Create a new category." },
      {
        name: "update_category",
        description: "Update an existing category by ID or slug.",
      },
      {
        name: "delete_category",
        description: "Delete a category by ID or slug.",
      },
    ],
  },
  {
    name: "Tags",
    description: "Manage tags in your Marble workspace.",
    tools: [
      { name: "get_tags", description: "Get a paginated list of tags." },
      { name: "get_tag", description: "Get a single tag by ID or slug." },
      { name: "create_tag", description: "Create a new tag." },
      {
        name: "update_tag",
        description: "Update an existing tag by ID or slug.",
      },
      { name: "delete_tag", description: "Delete a tag by ID or slug." },
    ],
  },
  {
    name: "Authors",
    description: "Manage authors in your Marble workspace.",
    tools: [
      { name: "get_authors", description: "Get a paginated list of authors." },
      { name: "get_author", description: "Get a single author by ID or slug." },
      { name: "create_author", description: "Create a new author." },
      {
        name: "update_author",
        description: "Update an existing author by ID or slug.",
      },
      { name: "delete_author", description: "Delete an author by ID or slug." },
    ],
  },
  {
    name: "Media",
    description: "Read, upload, update, and delete Marble media assets.",
    tools: [
      { name: "get_media", description: "Get a paginated list of media." },
      {
        name: "get_media_asset",
        description: "Get a single media asset by ID.",
      },
      {
        name: "upload_media_from_url",
        description: "Upload a remote file URL to Marble media.",
      },
      {
        name: "create_media_upload",
        description: "Get a signed URL to upload a local file.",
      },
      {
        name: "complete_media_upload",
        description: "Finish a local file upload.",
      },
      { name: "update_media", description: "Update media asset metadata." },
      { name: "delete_media", description: "Delete a media asset by ID." },
    ],
  },
  {
    name: "Fields",
    description: "Manage custom fields in your Marble workspace.",
    tools: [
      {
        name: "get_fields",
        description: "Get all custom field definitions.",
      },
      {
        name: "get_field",
        description: "Get a single custom field by ID or key.",
      },
      { name: "create_field", description: "Create a custom field." },
      {
        name: "update_field",
        description: "Update a custom field by ID or key.",
      },
      {
        name: "delete_field",
        description: "Delete a custom field by ID or key.",
      },
    ],
  },
  {
    name: "Feedback",
    description: "Tell the Marble team about bugs, gaps and confusing tools.",
    tools: [
      {
        name: "submit_feedback",
        description: "Send feedback about Marble, with the user's agreement.",
      },
    ],
  },
] as const;
